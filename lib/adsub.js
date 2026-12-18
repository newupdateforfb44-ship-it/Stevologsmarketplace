// ── ADS submissions ─────────────────────────────────────────────────────────
// Customers open ADS from the dashboard, pick an advertisement category, upload
// a picture, describe the ad, choose how people should contact them and PAY FROM
// THEIR WALLET. The moment the payment succeeds the ad appears in
// Admin → ADS Submissions as "Pending" and the admin is emailed. The admin
// approves / rejects / marks it Published (after posting it outside the site).
//
// SAFETY MODEL (same guarantees as Gift Delivery)
//  • The price always comes from the database (category price); the browser
//    only sends the category id.
//  • The submission record is written BEFORE the wallet is charged and carries a
//    client reference, so a double-tap / retry returns the SAME submission and
//    can never charge twice.
//  • The wallet is debited atomically (balance >= price) and the debit is
//    recorded as a Transaction with a unique txRef.
//  • A background reconciler finishes any submission that was charged but not
//    marked paid (server crash mid-request) and discards ones that never charged.
//  • Rejecting with refund (or any refund) happens exactly once (atomic claim +
//    unique refund txRef).
//  • Uploaded images are checked by size AND by their real file signature
//    (JPEG / PNG / WebP / GIF only) — the browser-reported type is never trusted.

const crypto = require('crypto');
const path = require('path');
const fs = require('fs');

const STATUSES = ['pending', 'approved', 'rejected', 'published'];   // 'awaiting_payment' is internal only
const STATUS_LABEL = { awaiting_payment: 'Awaiting payment', pending: 'Pending', approved: 'Approved', rejected: 'Rejected', published: 'Published' };
// What the CUSTOMER sees (friendlier wording)
const CUSTOMER_LABEL = { pending: 'Under review', approved: 'Approved', rejected: 'Rejected', published: 'ADS posted' };
const POSTED_MESSAGE = 'Good news, your ADS has been posted! 🎉 In a few minutes you will start seeing reactions and messages from people who saw it. Please keep your contact line open.';
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_PER_HOUR = 10;
const DEFAULT_MAX_DAYS = 30;

const DEFAULT_CATEGORIES = [
  ['Facebook', '📘', 'Show your ad to people on Facebook.', 3000],
  ['TikTok', '🎵', 'Reach people watching TikTok.', 2000],
  ['Instagram', '📸', 'Feed and story ads on Instagram.', 3000],
  ['X (Twitter)', '✖️', 'Promote your post on X.', 2000]
];
const MAX_PLATFORMS = 30;
const MAX_PICTURES = 7;

// ── Account credentials (customer's login for the ad) ──────────────────────
// Stored AES-256-GCM encrypted, shown only to admins, never returned to the
// customer, never emailed, and wiped when the ad is posted or rejected.
// Set ADSUB_CRED_KEY on Render to use a dedicated key (falls back to JWT_SECRET).
const credKey = () => crypto.createHash('sha256').update('adsub-creds:' + (process.env.ADSUB_CRED_KEY || process.env.JWT_SECRET || '')).digest();
function encCreds(obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', credKey(), iv);
  const enc = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return [iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join('.');
}
function decCreds(str) {
  try {
    if (!str) return null;
    const [iv, tag, enc] = str.split('.').map((x) => Buffer.from(x, 'base64'));
    const d = crypto.createDecipheriv('aes-256-gcm', credKey(), iv); d.setAuthTag(tag);
    return JSON.parse(Buffer.concat([d.update(enc), d.final()]).toString('utf8'));
  } catch (e) { return null; }
}
const DEFAULT_AD_TYPES = ['Business Ads', 'Product Ads', 'Celebrity Ads', 'Dating Ads', 'Apartment Ads', 'Job / Work Ads', 'Other Ads'];
// What each platform needs before the ad can be posted: [key, label, example, required]
const LOC = ['loc', 'Target location', 'e.g. Lagos and Abuja, Nigeria', true];
const AGE = ['age', 'Age range to reach', 'e.g. 18 - 45', true];
function fieldsFor(name) {
  const n = String(name || '').toLowerCase();
  if (n.includes('facebook')) return [['link', 'Facebook page or profile link', 'https://facebook.com/yourpage', true], LOC, AGE, ['gender', 'Gender to reach', 'All, men or women', false], ['goal', 'What do you want?', 'e.g. messages, page likes, sales', false]];
  if (n.includes('tiktok')) return [['user', 'TikTok username', '@yourname', true], ['link', 'Link to the TikTok video', 'https://tiktok.com/@you/video/…', true], LOC, AGE];
  if (n.includes('instagram')) return [['user', 'Instagram username', '@yourname', true], ['link', 'Post or reel link', 'https://instagram.com/p/…', false], LOC, AGE];
  if (n.includes('twitter') || n.startsWith('x')) return [['user', 'X (Twitter) username', '@yourname', true], ['link', 'Post link', 'https://x.com/you/status/…', false], LOC, ['interest', 'Audience interests', 'e.g. business, fashion', false]];
  return [['link', 'Page, profile or post link', 'https://…', true], LOC, AGE];
}
const DEFAULT_METHODS = [
  { name: 'WhatsApp', kind: 'phone', active: true }, { name: 'Telegram', kind: 'handle', active: true },
  { name: 'Zangi', kind: 'phone', active: true }, { name: 'Signal', kind: 'phone', active: true },
  { name: 'Phone Call', kind: 'phone', active: true }, { name: 'SMS', kind: 'phone', active: true },
  { name: 'Email', kind: 'email', active: true }, { name: 'Other', kind: 'any', active: true }
];

const clean = (v, max = 200) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const cleanMultiline = (v, max = 1500) => String(v == null ? '' : v).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
const money = (n) => Math.max(0, Math.round(Number(n) || 0));
const naira = (n) => '₦' + money(n).toLocaleString('en-NG');
const digits = (v) => String(v || '').replace(/[^\d]/g, '');

// Identify the real image type from the first bytes of the file.
function sniffImage(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' };
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { ext: 'png', mime: 'image/png' };
  const h6 = buf.slice(0, 6).toString('latin1');
  if (h6 === 'GIF87a' || h6 === 'GIF89a') return { ext: 'gif', mime: 'image/gif' };
  if (buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return { ext: 'webp', mime: 'image/webp' };
  return null;
}

function register(app, deps) {
  const { mongoose, User, Transaction, auth, anyAdminAuth, multer, cloudinary, cloudinaryConfigured, uploadDir, sendAdminEmail } = deps;

  // ── Models ────────────────────────────────────────────────────────────────
  const categorySchema = new mongoose.Schema({
    name: { type: String, required: true, trim: true, maxlength: 60 },
    icon: { type: String, default: '📣', maxlength: 500 },      // emoji OR uploaded logo URL
    description: { type: String, default: '', maxlength: 200 },
    price: { type: Number, required: true, min: 0 },            // price PER DAY
    active: { type: Boolean, default: true, index: true },
    sortOrder: { type: Number, default: 0 }
  }, { timestamps: true });
  const AdCategory = mongoose.models.AdSubCategory || mongoose.model('AdSubCategory', categorySchema);

  const submissionSchema = new mongoose.Schema({
    ref: { type: String, unique: true, index: true },
    clientRef: { type: String, index: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true, required: true },
    username: String,
    userEmail: String,
    categoryId: { type: mongoose.Schema.Types.ObjectId, index: true },
    categoryName: String,
    title: { type: String, required: true, maxlength: 120 },
    imageUrl: { type: String, default: '' },
    imageUrls: { type: [String], default: [] },
    adType: { type: String, default: '' },
    description: { type: String, default: '', maxlength: 1500 },
    location: { type: String, default: '', maxlength: 120 },
    extra: { type: String, default: '', maxlength: 300 },
    contactMethod: { type: String, default: '', maxlength: 40 },
    contactDetails: { type: String, default: '', maxlength: 120 },
    fbAccount: { type: String, default: '', maxlength: 200 },   // login id (email / phone / username) of the account the ad is posted from
    credsEnc: { type: String, default: '' },                    // encrypted password / activation code / other credentials
    credsWipedAt: Date,
    days: { type: Number, default: 1 },                         // how many days the ad should run
    pricePerDay: { type: Number, default: 0 },
    amount: { type: Number, default: 0 },                       // what the customer paid (pricePerDay x days)
    payTxRef: String,
    chargeStarted: { type: Boolean, default: false },
    paidAt: Date,
    status: { type: String, enum: ['awaiting_payment', 'pending', 'approved', 'rejected', 'published'], default: 'awaiting_payment', index: true },
    publishedAt: Date,
    endsAt: Date,
    refundedAt: Date,
    adminNote: { type: String, default: '' },
    details: [{ _id: false, label: String, value: String }],    // platform-specific answers
    history: [{ status: String, at: { type: Date, default: Date.now }, note: String }]
  }, { timestamps: true });
  const AdSubmission = mongoose.models.AdSubmission || mongoose.model('AdSubmission', submissionSchema);

  const settingsSchema = new mongoose.Schema({
    _id: { type: String, default: 'main' },
    enabled: { type: Boolean, default: true },
    notice: { type: String, default: '' },
    adTypes: { type: [String], default: undefined },
    maxDays: { type: Number, default: DEFAULT_MAX_DAYS },
    methods: { type: [{ name: String, kind: { type: String, default: 'any' }, active: { type: Boolean, default: true } }], default: undefined }
  });
  const AdSettings = mongoose.models.AdSubSettings || mongoose.model('AdSubSettings', settingsSchema);

  async function getSettings() {
    let s = await AdSettings.findById('main');
    if (!s) s = await AdSettings.create({ _id: 'main', methods: DEFAULT_METHODS });
    else if (!s.methods || !s.methods.length) { s.methods = DEFAULT_METHODS; await s.save(); }
    return s;
  }
  async function seedCategories() {
    try {
      if (await AdCategory.estimatedDocumentCount() > 0) return;
      await AdCategory.insertMany(DEFAULT_CATEGORIES.map((c, i) => ({ name: c[0], icon: c[1], description: c[2], price: c[3], sortOrder: i })));
    } catch (e) { console.error('[adsub] seed:', e.message); }
  }
  const ready = (mongoose.connection.readyState === 1 ? Promise.resolve() : new Promise((r) => mongoose.connection.once('open', r))).then(seedCategories);
  ready.catch(() => {});

  const newRef = () => 'ADS-' + crypto.randomBytes(4).toString('hex').toUpperCase();

  function publicSubmission(s) {
    const x = s.toObject ? s.toObject() : s;
    return { id: String(x._id), ref: x.ref, status: x.status, statusLabel: CUSTOMER_LABEL[x.status] || STATUS_LABEL[x.status] || x.status, categoryName: x.categoryName, title: x.title,
      imageUrl: x.imageUrl, imageUrls: x.imageUrls && x.imageUrls.length ? Array.from(x.imageUrls) : [x.imageUrl].filter(Boolean), adType: x.adType || '', description: x.description, location: x.location, extra: x.extra, contactMethod: x.contactMethod, contactDetails: x.contactDetails,
      amount: x.amount, days: x.days || 1, pricePerDay: x.pricePerDay || x.amount, paidAt: x.paidAt, createdAt: x.createdAt, refunded: !!x.refundedAt,
      publishedAt: x.publishedAt, endsAt: x.endsAt,
      message: x.status === 'published' ? POSTED_MESSAGE : '',
      note: x.status === 'rejected' ? (x.adminNote || '') : '' };
  }

  const adTypesOf = (s) => (s.adTypes && s.adTypes.length ? Array.from(s.adTypes) : DEFAULT_AD_TYPES);
  const removeImages = (s) => new Set([s.imageUrl, ...(s.imageUrls || [])]).forEach(removeLocalImage);

  // ── Image upload (memory → validate → store) ──────────────────────────────
  const memUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_IMAGE_BYTES, files: MAX_PICTURES, fields: 30 } });
  const parseForm = (req, res, next) => memUpload.array('images', MAX_PICTURES)(req, res, (err) => {
    if (!err) return next();
    const big = err.code === 'LIMIT_FILE_SIZE';
    res.status(400).json({ error: big ? 'A picture is too large. Maximum size is 5 MB each.' : (err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT') ? 'You can upload up to ' + MAX_PICTURES + ' pictures.' : 'Could not read the uploaded pictures. Please try again.' });
  });

  async function storeImage(file) {
    const kind = sniffImage(file.buffer);
    if (!kind) throw Object.assign(new Error('Please upload a real picture (JPG, PNG, WEBP or GIF).'), { status: 400 });
    if (cloudinaryConfigured) {
      return await new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(
          { folder: 'ksl/adsub', resource_type: 'image', public_id: crypto.randomBytes(12).toString('hex'), allowed_formats: ['jpg', 'png', 'webp', 'gif'] },
          (err, r) => (err ? reject(err) : resolve(r.secure_url)));
        stream.end(file.buffer);
      });
    }
    const name = 'adsub_' + Date.now() + '_' + crypto.randomBytes(6).toString('hex') + '.' + kind.ext;
    await fs.promises.writeFile(path.join(uploadDir, name), file.buffer);
    return '/uploads/' + name;
  }
  function removeLocalImage(url) {
    try {
      if (typeof url === 'string' && url.startsWith('/uploads/adsub_')) fs.unlink(path.join(uploadDir, path.basename(url)), () => {});
    } catch (e) { /* best effort */ }
  }

  // ── Payment finalisation ──────────────────────────────────────────────────
  async function notifyAdminPaid(s) {
    if (typeof sendAdminEmail !== 'function') return;
    const lines = [
      'A customer has PAID for an advertisement. Please review it in the admin panel.',
      '',
      'Ref: ' + s.ref, 'Platform: ' + s.categoryName, 'Type: ' + (s.adType || '-'), ...(s.details || []).map((d) => d.label + ': ' + d.value), 'Title / name: ' + s.title,
      'Customer: ' + (s.username || '') + (s.userEmail ? ' <' + s.userEmail + '>' : ''),
      'Duration: ' + (s.days || 1) + ' day(s) @ ' + naira(s.pricePerDay) + ' per day',
      'Amount paid: ' + naira(s.amount),
      'Contact: ' + s.contactMethod + ' — ' + s.contactDetails,
      'Account login id: ' + (s.fbAccount || '-') + '  (password, codes and other credentials are only in the admin panel)',
      '', 'Open Admin → ADS Submissions to approve, reject or mark it Published.'
    ];
    try { await sendAdminEmail(null, 'New ADS submission — ' + s.categoryName + ' (' + s.ref + ')', lines.join('\n')); }
    catch (e) { console.error('[adsub] admin email failed:', e.message); }
  }
  async function markPaid(id) {
    const s = await AdSubmission.findOneAndUpdate(
      { _id: id, status: 'awaiting_payment' },
      { $set: { status: 'pending', paidAt: new Date() }, $push: { history: { status: 'pending', note: 'Paid from wallet' } } },
      { new: true });
    if (s) notifyAdminPaid(s);
    return s;
  }
  async function reconcile() {
    try {
      const stale = await AdSubmission.find({ status: 'awaiting_payment', createdAt: { $lt: new Date(Date.now() - 2 * 60 * 1000) } }).limit(50);
      for (const s of stale) {
        const tx = await Transaction.findOne({ txRef: 'ads_' + s.ref, status: 'success' });
        if (tx) await markPaid(s._id);
        else if (s.chargeStarted) console.error('[adsub] SUBMISSION ' + s.ref + ' began charging but has no transaction — check the customer wallet manually.');
        else { await AdSubmission.deleteOne({ _id: s._id, status: 'awaiting_payment' }); removeImages(s); }
      }
    } catch (e) { console.error('[adsub] reconcile:', e.message); }
  }
  const timer = setInterval(reconcile, 5 * 60 * 1000); if (timer.unref) timer.unref();

  const activeMethods = (settings) => (settings.methods || []).filter((m) => m.active !== false);
  function validContact(method, details) {
    const d = clean(details, 120);
    if (d.length < 3) return 'Please enter your contact details.';
    if (method.kind === 'phone' && (digits(d).length < 7 || digits(d).length > 16)) return 'Please enter a valid ' + method.name + ' number (include the country code).';
    if (method.kind === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(d)) return 'Please enter a valid email address.';
    return '';
  }

  // ── Customer API ──────────────────────────────────────────────────────────
  // Tiny public status check so the dashboard can show / hide the "Post ADS" tile.
  app.get('/api/adsub/status', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try { await ready; const st = await getSettings(); res.json({ enabled: st.enabled !== false }); }
    catch (e) { res.json({ enabled: true }); }
  });
  app.get('/api/adsub/config', auth, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      await ready;
      const settings = await getSettings();
      if (!settings.enabled) return res.json({ enabled: false, categories: [], methods: [], maxDays: DEFAULT_MAX_DAYS, balance: money(req.user.balance) });
      const cats = await AdCategory.find({ active: true }).sort({ sortOrder: 1, createdAt: 1 }).lean();
      res.json({
        enabled: true, notice: settings.notice || '', maxDays: money(settings.maxDays) || DEFAULT_MAX_DAYS, balance: money(req.user.balance), maxImageMb: MAX_IMAGE_BYTES / 1048576, adTypes: adTypesOf(settings),
        categories: cats.map((c) => ({ id: String(c._id), name: c.name, icon: c.icon || '📣', description: c.description || '', price: money(c.price), fields: fieldsFor(c.name) })),
        methods: activeMethods(settings).map((m) => ({ name: m.name, kind: m.kind || 'any' }))
      });
    } catch (e) { console.error('[adsub] config', e.message); res.status(500).json({ error: 'Could not load ADS right now. Please try again.' }); }
  });

  app.post('/api/adsub/submit', auth, parseForm, async (req, res) => {
    try {
      await ready;
      const settings = await getSettings();
      if (!settings.enabled) return res.status(503).json({ error: 'ADS submissions are currently unavailable.' });
      const b = req.body || {};
      const clientRef = clean(b.clientRef, 64);

      // Retry / double-tap: return the existing submission instead of charging again.
      let sub = null;
      if (clientRef) {
        sub = await AdSubmission.findOne({ userId: req.user._id, clientRef });
        if (sub && sub.status !== 'awaiting_payment') {
          const u = await User.findById(req.user._id).select('balance');
          return res.json({ ok: true, duplicate: true, balance: money(u && u.balance), submission: publicSubmission(sub) });
        }
      }

      let amount, pricePerDay = 0, daysChosen = 1, details = [], adTypeFinal = '';
      if (sub) {
        amount = sub.amount;                       // resume a submission created but not yet charged
      } else {
        const catId = String(b.categoryId || '');
        if (!mongoose.Types.ObjectId.isValid(catId)) return res.status(400).json({ error: 'Please select an advertisement category.' });
        const cat = await AdCategory.findOne({ _id: catId, active: true });
        if (!cat) return res.status(400).json({ error: 'That category is no longer available. Please choose another.', refresh: true });
        for (const [key, label, , required] of fieldsFor(cat.name)) {
          const value = clean(b['f_' + key], 200);
          if (required && value.length < 2) return res.status(400).json({ error: 'Please fill in: ' + label + '.' });
          if (value) details.push({ label, value });
        }
        const title = clean(b.title, 120);
        if (title.length < 2) return res.status(400).json({ error: 'Please enter the person’s name or advertisement title.' });
        const description = cleanMultiline(b.description, 1500);
        if (description.length < 10) return res.status(400).json({ error: 'Please describe your advertisement (at least 10 characters).' });
        const method = activeMethods(settings).find((m) => m.name === clean(b.contactMethod, 40));
        if (!method) return res.status(400).json({ error: 'Please select a contact method.' });
        const contactErr = validContact(method, b.contactDetails);
        if (contactErr) return res.status(400).json({ error: contactErr });
        const fbAccount = clean(b.fbAccount, 200);
        if (fbAccount.length < 3) return res.status(400).json({ error: 'Please enter the email, phone number or username of the account to use for your ad.' });
        const fbPassword = String(b.fbPassword == null ? '' : b.fbPassword).slice(0, 200);
        if (fbPassword.length < 4) return res.status(400).json({ error: 'Please enter the password of that account.' });
        const credsEnc = encCreds({ password: fbPassword, code: clean(b.fbCode, 120), other: cleanMultiline(b.fbOther, 600) });
        const files = req.files || [];
        if (!files.length) return res.status(400).json({ error: 'Please upload at least one picture.' });
        if (!files.every((f) => sniffImage(f.buffer))) return res.status(400).json({ error: 'One of the files is not a valid picture. Please use JPG, PNG, WEBP or GIF.' });
        const adType = clean(b.adType, 60);
        if (!adTypesOf(settings).includes(adType)) return res.status(400).json({ error: 'Please choose the type of ADS.' });
        // "Other Ads": the customer must type the kind of ad themselves.
        adTypeFinal = adType;
        if (/^other/i.test(adType)) {
          const custom = clean(b.adTypeCustom, 60);
          if (custom.length < 3) return res.status(400).json({ error: 'Please type the type of ADS you want to post.' });
          adTypeFinal = 'Other: ' + custom;
        }

        const maxDays = money(settings.maxDays) || DEFAULT_MAX_DAYS;
        const days = Math.floor(Number(b.days));
        if (!(days >= 1 && days <= maxDays)) return res.status(400).json({ error: 'Please choose how many days the ad should run (1 to ' + maxDays + ').' });
        pricePerDay = money(cat.price);
        if (!(pricePerDay > 0)) return res.status(400).json({ error: 'This category has no price set. Please contact support.' });
        amount = pricePerDay * days;                    // calculated on the server, never taken from the browser
        daysChosen = days;

        // Simple abuse guard.
        const recent = await AdSubmission.countDocuments({ userId: req.user._id, createdAt: { $gt: new Date(Date.now() - 3600 * 1000) } });
        if (recent >= MAX_PER_HOUR) return res.status(429).json({ error: 'You have submitted too many ads in the last hour. Please try again later.' });

        // Check the wallet BEFORE uploading or writing anything.
        const fresh = await User.findById(req.user._id).select('balance');
        const bal = money(fresh && fresh.balance);
        if (bal < amount) return res.status(402).json({ error: 'Your wallet balance is too low. Please fund your wallet to submit this advertisement.', insufficient: true, balance: bal, total: amount, shortfall: amount - bal });

        const imageUrls = [];
        try { for (const f of files) imageUrls.push(await storeImage(f)); }
        catch (e) { imageUrls.forEach(removeLocalImage); if (e.status) return res.status(e.status).json({ error: e.message }); console.error('[adsub] image store', e.message); return res.status(500).json({ error: 'Could not save your pictures. Please try again.' }); }
        const imageUrl = imageUrls[0];

        for (let attempt = 0; attempt < 4 && !sub; attempt++) {
          try {
            sub = await AdSubmission.create({
              ref: newRef(), clientRef: clientRef || undefined, userId: req.user._id, username: req.user.name || req.user.email || '', userEmail: req.user.email || '',
              categoryId: cat._id, categoryName: cat.name, details, title, imageUrl, imageUrls, adType: adTypeFinal, description,
              location: clean(b.location, 120), extra: clean(b.extra, 300),
              contactMethod: method.name, contactDetails: clean(b.contactDetails, 120), fbAccount, credsEnc, days: daysChosen, pricePerDay, amount,
              status: 'awaiting_payment', history: [{ status: 'awaiting_payment', note: 'Submission created' }]
            });
          } catch (e) { if (!(e && e.code === 11000)) { imageUrls.forEach(removeLocalImage); throw e; } }
        }
        if (!sub) { imageUrls.forEach(removeLocalImage); return res.status(500).json({ error: 'Could not create your submission. Please try again.' }); }
      }

      // Charge the wallet atomically. A Transaction with a unique txRef proves it happened exactly once.
      const txRef = 'ads_' + sub.ref;
      const already = await Transaction.findOne({ txRef, status: 'success' });
      let balanceAfter;
      if (already) {
        const u = await User.findById(req.user._id).select('balance'); balanceAfter = money(u && u.balance);
      } else {
        await AdSubmission.updateOne({ _id: sub._id }, { $set: { chargeStarted: true } });
        const debited = await User.findOneAndUpdate({ _id: req.user._id, balance: { $gte: amount } }, { $inc: { balance: -amount } }, { new: true });
        if (!debited) {
          await AdSubmission.deleteOne({ _id: sub._id, status: 'awaiting_payment' });   // debit did not happen
          removeImages(sub);
          const u = await User.findById(req.user._id).select('balance'); const bal = money(u && u.balance);
          return res.status(402).json({ error: 'Your wallet balance is too low. Please fund your wallet to submit this advertisement.', insufficient: true, balance: bal, total: amount, shortfall: Math.max(0, amount - bal) });
        }
        balanceAfter = money(debited.balance);
        try {
          await Transaction.create({ userId: req.user._id, type: 'purchase', amount, description: 'ADS submission ' + sub.ref + ' (' + sub.categoryName + ')', status: 'success', txRef });
        } catch (e) { console.error('[adsub] transaction record failed (wallet WAS charged):', e.message); }
      }
      const paid = await markPaid(sub._id);
      const final = paid || (await AdSubmission.findById(sub._id));
      res.json({ ok: true, balance: balanceAfter, submission: publicSubmission(final) });
    } catch (e) {
      console.error('[adsub] submit', e.message);
      res.status(500).json({ error: 'Something went wrong. If your wallet was charged, your ad is saved — check My ADS before trying again.' });
    }
  });

  app.get('/api/adsub/mine', auth, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const rows = await AdSubmission.find({ userId: req.user._id, status: { $ne: 'awaiting_payment' } }).sort({ createdAt: -1 }).limit(50);
      res.json({ submissions: rows.map(publicSubmission) });
    } catch (e) { res.status(500).json({ error: 'Could not load your ads.' }); }
  });

  // ── Admin API ─────────────────────────────────────────────────────────────
  app.get('/api/admin/adsub/overview', anyAdminAuth, async (req, res) => {
    try {
      await ready;
      const q = { status: { $ne: 'awaiting_payment' } };
      if (STATUSES.includes(req.query.status)) q.status = req.query.status;
      if (mongoose.Types.ObjectId.isValid(String(req.query.categoryId || ''))) q.categoryId = req.query.categoryId;
      const term = clean(req.query.q, 60);
      if (term) { const rx = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); q.$or = [{ title: rx }, { ref: rx }, { username: rx }, { userEmail: rx }, { contactDetails: rx }, { fbAccount: rx }]; }
      const [subs, agg, cats, settings] = await Promise.all([
        AdSubmission.find(q).sort({ createdAt: -1 }).limit(300).lean(),
        AdSubmission.aggregate([{ $match: { status: { $ne: 'awaiting_payment' } } }, { $group: { _id: '$status', n: { $sum: 1 }, amt: { $sum: '$amount' } } }]),
        AdCategory.find().sort({ sortOrder: 1, createdAt: 1 }).lean(),
        getSettings()
      ]);
      const stats = { pending: 0, approved: 0, rejected: 0, published: 0, revenue: 0 };
      agg.forEach((a) => { stats[a._id] = a.n; });
      // revenue = money kept (not refunded)
      const kept = await AdSubmission.aggregate([{ $match: { status: { $ne: 'awaiting_payment' }, refundedAt: { $exists: false } } }, { $group: { _id: null, amt: { $sum: '$amount' } } }]);
      stats.revenue = kept[0] ? kept[0].amt : 0;
      const ids = [...new Set(subs.map((o) => String(o.userId)))];
      const users = await User.find({ _id: { $in: ids } }).select('name email').lean();
      const umap = new Map(users.map((u) => [String(u._id), u]));
      res.json({
        stats, statuses: STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] })),
        settings: { adTypes: adTypesOf(settings), enabled: settings.enabled, notice: settings.notice || '', maxDays: money(settings.maxDays) || DEFAULT_MAX_DAYS, methods: (settings.methods || []).map((m) => ({ name: m.name, kind: m.kind || 'any', active: m.active !== false })) },
        categories: cats.map((c) => ({ id: String(c._id), name: c.name, icon: c.icon, description: c.description, price: c.price, active: c.active, sortOrder: c.sortOrder })),
        submissions: subs.map((o) => { const u = umap.get(String(o.userId)) || {}; const creds = decCreds(o.credsEnc); delete o.credsEnc; return { ...o, creds, id: String(o._id), customer: { name: u.name || o.username || '', email: u.email || o.userEmail || '' }, statusLabel: STATUS_LABEL[o.status], refunded: !!o.refundedAt }; })
      });
    } catch (e) { console.error('[adsub] overview', e.message); res.status(500).json({ error: 'Failed to load ADS submissions' }); }
  });

  app.patch('/api/admin/adsub/submissions/:id', anyAdminAuth, async (req, res) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(400).json({ error: 'Invalid id' });
      const b = req.body || {};
      const s = await AdSubmission.findById(req.params.id);
      if (!s || s.status === 'awaiting_payment') return res.status(404).json({ error: 'Submission not found' });
      if (b.adminNote !== undefined) s.adminNote = cleanMultiline(b.adminNote, 500);

      if (b.status !== undefined && b.status !== s.status) {
        if (!STATUSES.includes(b.status)) return res.status(400).json({ error: 'Invalid status' });
        if (s.refundedAt) return res.status(400).json({ error: 'This ad was refunded and cannot be reopened. Ask the customer to submit a new one.' });

        if (b.status === 'rejected') {
          const refund = b.refund !== false && b.refund !== 'false';
          const set = { status: 'rejected', adminNote: s.adminNote, credsEnc: '', credsWipedAt: new Date() };
          if (refund) set.refundedAt = new Date();
          // Atomic claim so a double click can never refund twice.
          const claimed = await AdSubmission.findOneAndUpdate({ _id: s._id, status: { $in: ['pending', 'approved', 'published'] }, refundedAt: { $exists: false } },
            { $set: set, $push: { history: { status: 'rejected', note: refund ? 'Rejected by admin — wallet refunded' : 'Rejected by admin — no refund' } } }, { new: true });
          if (!claimed) return res.status(409).json({ error: 'This ad was just changed. Refresh and try again.' });
          if (refund) {
            await User.updateOne({ _id: s.userId }, { $inc: { balance: s.amount } });
            try { await Transaction.create({ userId: s.userId, type: 'refund', amount: s.amount, description: 'Refund — ADS ' + s.ref + ' rejected', status: 'success', txRef: 'ads_r_' + s._id }); } catch (e) { /* already recorded */ }
          }
          return res.json({ ok: true, refunded: refund ? s.amount : 0 });
        }
        s.status = b.status;
        if (b.status === 'published') { s.credsEnc = ''; s.credsWipedAt = new Date(); s.publishedAt = new Date(); s.endsAt = new Date(Date.now() + (s.days || 1) * 86400000); }
        else { s.publishedAt = undefined; s.endsAt = undefined; }
        s.history.push({ status: b.status, note: 'Marked as ' + STATUS_LABEL[b.status] });
      }
      await s.save();
      res.json({ ok: true });
    } catch (e) { console.error('[adsub] update', e.message); res.status(500).json({ error: 'Could not update the submission.' }); }
  });

  app.delete('/api/admin/adsub/submissions/:id', anyAdminAuth, async (req, res) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(400).json({ error: 'Invalid id' });
      const s = await AdSubmission.findOneAndDelete({ _id: req.params.id, status: { $ne: 'awaiting_payment' } });
      if (!s) return res.status(404).json({ error: 'Submission not found' });
      removeImages(s);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: 'Could not delete the submission.' }); }
  });

  // Platform logo upload -> returns the URL to save as the platform's icon
  const logoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } });
  app.post('/api/admin/adsub/logo', anyAdminAuth, (req, res) => logoUpload.single('logo')(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Logo is too large. Maximum size is 2 MB.' : 'Could not read the logo file.' });
    try {
      if (!req.file) return res.status(400).json({ error: 'Choose a logo image first.' });
      res.json({ ok: true, url: await storeImage(req.file) });
    } catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : 'Could not save the logo.' }); }
  }));

  // Categories
  const cleanIcon = (v) => { const t = clean(v, 500); return /^(\/uploads\/|https:\/\/)/.test(t) ? t : (t.slice(0, 8) || '📣'); };
  const catFields = (b) => ({ name: clean(b.name, 60), icon: cleanIcon(b.icon), description: clean(b.description, 200), price: money(b.price), sortOrder: Math.floor(Number(b.sortOrder) || 0) });
  app.post('/api/admin/adsub/categories', anyAdminAuth, async (req, res) => {
    try {
      const f = catFields(req.body || {});
      if (f.name.length < 2) return res.status(400).json({ error: 'Enter a category name.' });
      if (!(f.price > 0)) return res.status(400).json({ error: 'Set a price greater than zero.' });
      if (await AdCategory.countDocuments() >= MAX_PLATFORMS) return res.status(400).json({ error: 'You can have up to ' + MAX_PLATFORMS + ' platforms. Edit or delete one first.' });
      const c = await AdCategory.create({ ...f, active: req.body.active !== false });
      res.json({ ok: true, id: String(c._id) });
    } catch (e) { res.status(500).json({ error: 'Could not create the category.' }); }
  });
  app.put('/api/admin/adsub/categories/:id', anyAdminAuth, async (req, res) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(400).json({ error: 'Invalid id' });
      const b = req.body || {}; const upd = {};
      if (b.name !== undefined) { upd.name = clean(b.name, 60); if (upd.name.length < 2) return res.status(400).json({ error: 'Enter a category name.' }); }
      if (b.icon !== undefined) upd.icon = cleanIcon(b.icon);
      if (b.description !== undefined) upd.description = clean(b.description, 200);
      if (b.price !== undefined) { upd.price = money(b.price); if (!(upd.price > 0)) return res.status(400).json({ error: 'Set a price greater than zero.' }); }
      if (b.sortOrder !== undefined) upd.sortOrder = Math.floor(Number(b.sortOrder) || 0);
      if (b.active !== undefined) upd.active = b.active === true || b.active === 'true';
      const c = await AdCategory.findByIdAndUpdate(req.params.id, { $set: upd }, { new: true });
      if (!c) return res.status(404).json({ error: 'Category not found' });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: 'Could not update the category.' }); }
  });
  app.delete('/api/admin/adsub/categories/:id', anyAdminAuth, async (req, res) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(400).json({ error: 'Invalid id' });
      await AdCategory.findByIdAndDelete(req.params.id);   // past submissions keep their own category name
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: 'Could not delete the category.' }); }
  });

  // Settings: on/off, notice, contact methods
  app.post('/api/admin/adsub/settings', anyAdminAuth, async (req, res) => {
    try {
      const b = req.body || {}; const s = await getSettings();
      if (b.enabled !== undefined) s.enabled = b.enabled === true || b.enabled === 'true';
      if (b.notice !== undefined) s.notice = cleanMultiline(b.notice, 300);
      if (Array.isArray(b.adTypes)) {
        // Any number of ADS types (up to 60); duplicates ignored, so "Dating Ads" and "dating ads" count once
        const seenType = new Set(); const types = [];
        for (const t of b.adTypes.slice(0, 200)) {
          const name = clean(t, 60); const key = name.toLowerCase();
          if (!name || seenType.has(key)) continue; seenType.add(key); types.push(name);
        }
        s.adTypes = types.slice(0, 60);
      }
      if (b.maxDays !== undefined) { const m = Math.floor(Number(b.maxDays)); if (!(m >= 1 && m <= 365)) return res.status(400).json({ error: 'Maximum days must be between 1 and 365.' }); s.maxDays = m; }
      if (Array.isArray(b.methods)) {
        const seen = new Set(); const list = [];
        for (const m of b.methods.slice(0, 20)) {
          const name = clean(m && m.name, 40); if (!name || seen.has(name.toLowerCase())) continue; seen.add(name.toLowerCase());
          list.push({ name, kind: ['phone', 'handle', 'email', 'any'].includes(m.kind) ? m.kind : 'any', active: m.active !== false });
        }
        if (!list.length) return res.status(400).json({ error: 'Keep at least one contact method.' });
        s.methods = list;
      }
      await s.save();
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: 'Could not save settings.' }); }
  });
}

module.exports = { register };
