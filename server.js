import express from 'express';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
// AI Studio requires the app to listen strictly on port 3000 (0.0.0.0).
// Do not use process.env.PORT as Cloud Run injects PORT=8080 which collides with container ingress.
const PORT = 3000;

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));

// Block direct static access to sensitive server files, data stores, and environment files
const BLOCKED_STATIC_PREFIXES = [
  '/data',
  '/scripts',
  '/.aistudio',
  '/.env',
  '/server.js',
  '/package.json',
  '/bun.lock',
  '/firebase-blueprint.json',
  '/firestore.rules',
  '/draft_firestore.rules',
  '/security_spec.md',
  '/firestore.rules.test.ts',
  '/eslint.config.js',
  '/firebase-applet-config.json'
];
app.use((req, res, next) => {
  const normalizedPath = req.path.toLowerCase();
  if (BLOCKED_STATIC_PREFIXES.some(prefix => normalizedPath === prefix || normalizedPath.startsWith(prefix + '/'))) {
    return res.status(403).json({ success: false, error: 'Forbidden' });
  }
  next();
});

// Serve static assets from public/ and workspace root
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.static(__dirname));

// Data paths
const PATRONS_FILE = path.join(__dirname, 'data', 'patrons.json');
const PRODUCTS_FILE = path.join(__dirname, 'data', 'catalog_products.json');
const FESTIVE_FILE = path.join(__dirname, 'data', 'festive_products.json');
const ORDERS_FILE = path.join(__dirname, 'data', 'orders.json');
const CATEGORIES_FILE = path.join(__dirname, 'data', 'categories.json');
const CATALOGS_FILE = path.join(__dirname, 'data', 'catalogs.json');
const INQUIRIES_FILE = path.join(__dirname, 'data', 'inquiries.json');
const REPORT_FILE = path.join(__dirname, 'data', 'import_report.json');
const ADMIN_AUDIT_FILE = path.join(__dirname, 'data', 'admin_audit_log.json');
const ADMIN_CRED_FILE = path.join(__dirname, 'data', 'admin_credentials.json');
const RAW_MATERIALS_FILE = path.join(__dirname, 'data', 'raw_materials.json');
const FIREBASE_CONFIG_FILE = path.join(__dirname, 'firebase-applet-config.json');

function loadFirebaseAppletConfig() {
  try {
    if (fs.existsSync(FIREBASE_CONFIG_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(FIREBASE_CONFIG_FILE, 'utf-8'));
      if (parsed && parsed.projectId && parsed.apiKey && parsed.firestoreDatabaseId) {
        return {
          apiKey: parsed.apiKey,
          authDomain: parsed.authDomain,
          projectId: parsed.projectId,
          storageBucket: parsed.storageBucket,
          messagingSenderId: parsed.messagingSenderId,
          appId: parsed.appId,
          firestoreDatabaseId: parsed.firestoreDatabaseId
        };
      }
    }
  } catch (err) {
    console.error('Failed to read firebase-applet-config.json:', err.message);
  }
  return null;
}

// ================= CHIEF CURATOR SECURITY CONFIG =================
const ADMIN_WHITELIST_EMAIL = 'kmbhanucharanreddy@gmail.com';
const GOOGLE_OAUTH_CLIENT_ID = '131666702323-3a97a7nnfrkmg7avg5stc8c75i8f09bs.apps.googleusercontent.com';
const ADMIN_IDLE_TIMEOUT_MS = 15 * 60 * 1000;       // 15 minutes inactivity timeout
const ADMIN_ABSOLUTE_TIMEOUT_MS = 2 * 60 * 60 * 1000; // 2 hours absolute session cap
const ADMIN_SESSION_SECRET = process.env.VASTRA_ADMIN_SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const VALID_TRACKING_STAGES = ['Placed', 'Atelier Tailoring', 'Dispatched', 'Delivered'];
const VALID_TAILORING_SUBSTAGES = [
  'Fabric Sourcing',
  'Pattern Cutting',
  'Hand Embroidery / Zardozi',
  'First Fitting',
  'Final Finishing & QC'
];
const VALID_FITTING_STATUSES = ['Not Required', 'Scheduled', 'Completed'];
const VALID_PAYMENT_STATUSES = ['Paid in Full', '50% Advance Paid', 'Balance Due'];
const VALID_COURIER_PARTNERS = ['', 'Blue Dart', 'Delhivery', 'DHL Express', 'Hand Delivery'];
const VALID_MATERIAL_UNITS = ['meters', 'spools', 'pieces', 'grams', 'rolls'];
const VALID_INQUIRY_STATUSES = ['New', 'Contacted', 'In Fitting', 'Completed', 'Archived'];

function normalizeOrderRecord(raw) {
  const order = raw && typeof raw === 'object' ? { ...raw } : {};
  const amount = Math.max(0, Number(order.amount) || 0);
  const trackingStage = VALID_TRACKING_STAGES.includes(order.trackingStage)
    ? order.trackingStage
    : 'Placed';
  const assignedArtisan = typeof order.assignedArtisan === 'string' && order.assignedArtisan.trim()
    ? order.assignedArtisan.trim().slice(0, 120)
    : 'Unassigned';
  const tailoringSubStage = VALID_TAILORING_SUBSTAGES.includes(order.tailoringSubStage)
    ? order.tailoringSubStage
    : 'Fabric Sourcing';
  const fittingDate = typeof order.fittingDate === 'string'
    ? order.fittingDate.trim().slice(0, 32)
    : '';
  const fittingStatus = VALID_FITTING_STATUSES.includes(order.fittingStatus)
    ? order.fittingStatus
    : 'Not Required';

  let paymentStatus = VALID_PAYMENT_STATUSES.includes(order.paymentStatus)
    ? order.paymentStatus
    : 'Paid in Full';

  let advanceAmount;
  if (typeof order.advanceAmount === 'number' && Number.isFinite(order.advanceAmount)) {
    advanceAmount = Math.min(amount, Math.max(0, Math.round(order.advanceAmount)));
  } else if (paymentStatus === 'Paid in Full') {
    advanceAmount = amount;
  } else if (paymentStatus === '50% Advance Paid') {
    advanceAmount = Math.round(amount * 0.5);
  } else {
    advanceAmount = 0;
  }

  let balanceDue;
  if (typeof order.balanceDue === 'number' && Number.isFinite(order.balanceDue)) {
    balanceDue = Math.min(amount, Math.max(0, Math.round(order.balanceDue)));
  } else {
    balanceDue = Math.max(0, amount - advanceAmount);
  }

  if (paymentStatus === 'Paid in Full') {
    advanceAmount = amount;
    balanceDue = 0;
  } else if (balanceDue <= 0 && amount > 0) {
    paymentStatus = 'Paid in Full';
    advanceAmount = amount;
    balanceDue = 0;
  }

  const courierPartner = typeof order.courierPartner === 'string' && VALID_COURIER_PARTNERS.includes(order.courierPartner.trim())
    ? order.courierPartner.trim()
    : '';
  const awbNumber = typeof order.awbNumber === 'string'
    ? order.awbNumber.trim().slice(0, 100)
    : '';

  return {
    ...order,
    amount,
    trackingStage,
    status: trackingStage === 'Delivered' ? 'Completed' : (order.status || 'In Progress'),
    assignedArtisan,
    tailoringSubStage,
    fittingDate,
    fittingStatus,
    paymentStatus,
    advanceAmount,
    balanceDue,
    courierPartner,
    awbNumber,
    dispatchBalanceOverride: Boolean(order.dispatchBalanceOverride),
    invoiceNumber: typeof order.invoiceNumber === 'string' ? order.invoiceNumber.trim().slice(0, 64) : ''
  };
}

function normalizeMaterialRecord(raw) {
  const m = raw && typeof raw === 'object' ? raw : {};
  const quantity = Math.max(0, Math.round((Number(m.quantity) || 0) * 100) / 100);
  const lowStockThreshold = Math.max(0, Math.round((Number(m.lowStockThreshold) || 0) * 100) / 100);
  const unit = VALID_MATERIAL_UNITS.includes(m.unit) ? m.unit : 'meters';
  return {
    id: String(m.id || '').trim().slice(0, 128),
    sku: String(m.sku || '').trim().toUpperCase().slice(0, 64),
    name: String(m.name || '').trim().slice(0, 160),
    category: String(m.category || 'Silk Fabrics').trim().slice(0, 80),
    quantity,
    unit,
    lowStockThreshold,
    supplier: String(m.supplier || '').trim().slice(0, 160),
    isLowStock: quantity < lowStockThreshold,
    updatedBy: String(m.updatedBy || ADMIN_WHITELIST_EMAIL).trim().slice(0, 254),
    updatedAt: m.updatedAt || new Date().toISOString()
  };
}

// Active server-side admin sessions keyed by unique jti
const activeAdminSessions = new Map();

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0].trim();
  return req.socket?.remoteAddress || 'unknown';
}

function appendAuditLog({ eventType, outcome, actorEmail, target = '', detail = '', ip = '' }) {
  const logs = readJsonFile(ADMIN_AUDIT_FILE, []);
  const entry = {
    id: `AUD-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
    timestamp: new Date().toISOString(),
    eventType: String(eventType || 'EVENT'),
    outcome: String(outcome || 'INFO'),
    actorEmail: String(actorEmail || 'anonymous'),
    target: String(target || ''),
    detail: String(detail || ''),
    ip: String(ip || '')
  };
  logs.unshift(entry);
  if (logs.length > 500) logs.length = 500;
  writeJsonFile(ADMIN_AUDIT_FILE, logs);
  return entry;
}

function isSafeImageUrl(url) {
  if (!url || typeof url !== 'string') return true;
  const trimmed = url.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function signAdminPayload(payloadObj) {
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  const sig = crypto.createHmac('sha256', ADMIN_SESSION_SECRET).update(payloadB64).digest('base64url');
  return `${payloadB64}.${sig}`;
}

function createAdminSession(email, authMethod, profileInfo = {}) {
  const now = Date.now();
  const jti = crypto.randomBytes(24).toString('hex');
  const session = {
    jti,
    email: email.toLowerCase(),
    name: profileInfo.name || 'Bhanu Charan Reddy',
    picture: profileInfo.picture || '',
    authMethod,
    createdAt: now,
    lastActivityAt: now,
    absoluteExpiresAt: now + ADMIN_ABSOLUTE_TIMEOUT_MS
  };
  activeAdminSessions.set(jti, session);
  const token = signAdminPayload({ jti, email: session.email, iat: now });
  return { token, session };
}

function verifyAdminToken(token, touchActivity = true) {
  if (!token || typeof token !== 'string' || !token.includes('.')) {
    return { valid: false, reason: 'MISSING_OR_MALFORMED' };
  }
  const parts = token.split('.');
  if (parts.length !== 2) return { valid: false, reason: 'MALFORMED' };
  const [payloadB64, providedSig] = parts;
  const expectedSig = crypto.createHmac('sha256', ADMIN_SESSION_SECRET).update(payloadB64).digest('base64url');

  const sigBufA = Buffer.from(providedSig);
  const sigBufB = Buffer.from(expectedSig);
  if (sigBufA.length !== sigBufB.length || !crypto.timingSafeEqual(sigBufA, sigBufB)) {
    return { valid: false, reason: 'INVALID_SIGNATURE' };
  }

  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8'));
  } catch {
    return { valid: false, reason: 'INVALID_PAYLOAD' };
  }

  if (!payload?.jti || payload.email?.toLowerCase() !== ADMIN_WHITELIST_EMAIL) {
    return { valid: false, reason: 'UNAUTHORIZED_EMAIL' };
  }

  const session = activeAdminSessions.get(payload.jti);
  if (!session) {
    return { valid: false, reason: 'SESSION_REVOKED' };
  }

  const now = Date.now();
  if (now - session.lastActivityAt > ADMIN_IDLE_TIMEOUT_MS || now > session.absoluteExpiresAt) {
    activeAdminSessions.delete(payload.jti);
    appendAuditLog({
      eventType: 'SESSION_TIMEOUT',
      outcome: 'LOCKED',
      actorEmail: session.email,
      detail: 'Admin session expired due to 15-minute inactivity limit or absolute cap.'
    });
    return { valid: false, reason: 'SESSION_EXPIRED' };
  }

  if (touchActivity) {
    session.lastActivityAt = now;
  }

  return {
    valid: true,
    session,
    remainingIdleMs: Math.max(0, ADMIN_IDLE_TIMEOUT_MS - (now - session.lastActivityAt))
  };
}

function extractBearerToken(req) {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return '';
}

function requireAdminAuth(req, res, next) {
  const token = extractBearerToken(req);
  const verification = verifyAdminToken(token, true);
  if (!verification.valid) {
    if (verification.reason !== 'SESSION_EXPIRED') {
      appendAuditLog({
        eventType: 'API_ACCESS_DENIED',
        outcome: 'DENIED',
        actorEmail: 'unauthenticated',
        target: `${req.method} ${req.originalUrl}`,
        detail: `Blocked request (${verification.reason})`,
        ip: getClientIp(req)
      });
    }
    return res.status(403).json({
      success: false,
      error: verification.reason === 'SESSION_EXPIRED'
        ? 'Session timed out after 15 minutes of inactivity. Please re-authenticate.'
        : 'Unauthorized Atelier Access — Restricted to Chief Curator.',
      code: verification.reason
    });
  }

  if (verification.session.email.toLowerCase() !== ADMIN_WHITELIST_EMAIL) {
    return res.status(403).json({
      success: false,
      error: 'Unauthorized Atelier Access — Restricted to Chief Curator.',
      code: 'UNAUTHORIZED_EMAIL'
    });
  }

  req.admin = verification.session;
  req.adminRemainingIdleMs = verification.remainingIdleMs;
  next();
}

function getStoredAdminPasscodeRecord() {
  const record = readJsonFile(ADMIN_CRED_FILE, null);
  if (record && record.salt && record.hash) return record;
  return null;
}

function verifyScryptPasscode(passcode, record) {
  const derived = crypto.scryptSync(passcode, record.salt, 64);
  const stored = Buffer.from(record.hash, 'hex');
  return derived.length === stored.length && crypto.timingSafeEqual(derived, stored);
}

function verifyEnvPasscode(passcode, envPasscode) {
  const hashA = crypto.createHash('sha256').update(String(passcode)).digest();
  const hashB = crypto.createHash('sha256').update(String(envPasscode)).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function readJsonFile(filePath, defaultValue = []) {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    }
  } catch (err) {
    console.error(`Error reading ${filePath}:`, err.message);
  }
  return defaultValue;
}

function writeJsonFile(filePath, data) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
    return true;
  } catch (err) {
    console.error(`Error writing ${filePath}:`, err.message);
    return false;
  }
}

// ================= API ROUTES =================

// 1. Get products (with filtering, search, sorting) — surfaces published items from Catalog & Festive stores
app.get('/api/catalog/products', (req, res) => {
  const { occasion, category, gender, search, sort, includeUnpublished } = req.query;
  const catalogItems = readJsonFile(PRODUCTS_FILE, []).map(item => ({
    ...item,
    collection: item.collection || 'catalog'
  }));
  const festiveItems = readJsonFile(FESTIVE_FILE, []).map(item => ({
    ...item,
    collection: item.collection || 'festive',
    occasion: item.occasion || 'Festive'
  }));

  // Deduplicate by code so any newly added Admin garment appears seamlessly on /clothing-catalog
  const seenCodes = new Set();
  let products = [...catalogItems, ...festiveItems].filter(item => {
    const key = (item.code || item.id || '').toLowerCase();
    if (!key) return true;
    if (seenCodes.has(key)) return false;
    seenCodes.add(key);
    return true;
  });

  if (includeUnpublished !== 'true') {
    products = products.filter(p =>
      p.published !== false &&
      p.inStock !== false &&
      (typeof p.stock !== 'number' || p.stock > 0)
    );
  }

  if (occasion && occasion !== 'all') {
    products = products.filter(p => p.occasion?.toLowerCase() === occasion.toLowerCase());
  }

  if (category && category !== 'all') {
    products = products.filter(p => p.category?.toLowerCase() === category.toLowerCase());
  }

  if (gender && gender !== 'all') {
    products = products.filter(p => p.gender?.toLowerCase() === gender.toLowerCase());
  }

  if (search && search.trim() !== '') {
    const q = search.toLowerCase().trim();
    products = products.filter(p =>
      p.name?.toLowerCase().includes(q) ||
      p.code?.toLowerCase().includes(q) ||
      p.description?.toLowerCase().includes(q) ||
      p.fabric?.toLowerCase().includes(q) ||
      p.occasion?.toLowerCase().includes(q) ||
      p.category?.toLowerCase().includes(q) ||
      p.colors?.some(c => c.toLowerCase().includes(q))
    );
  }

  if (sort === 'name-asc') {
    products.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  } else if (sort === 'name-desc') {
    products.sort((a, b) => (b.name || '').localeCompare(a.name || ''));
  } else if (sort === 'code-asc') {
    products.sort((a, b) => (a.code || '').localeCompare(b.code || ''));
  }

  res.json({ success: true, count: products.length, products });
});

// 2. Get single product by id or code
app.get('/api/catalog/products/:id', (req, res) => {
  const { id } = req.params;
  const products = [...readJsonFile(PRODUCTS_FILE, []), ...readJsonFile(FESTIVE_FILE, [])];
  const product = products.find(p => p.id === id || p.code?.toLowerCase() === id.toLowerCase());

  if (!product) {
    return res.status(404).json({ success: false, error: 'Product not found' });
  }

  res.json({ success: true, product });
});

// 2b. Get Vastra Festive Collection products
app.get('/api/festive/products', (req, res) => {
  const { category, search, includeHidden } = req.query;
  let products = readJsonFile(FESTIVE_FILE, []);

  if (includeHidden !== 'true') {
    products = products.filter(p => p.published !== false && p.inStock !== false && (typeof p.stock !== 'number' || p.stock > 0));
  }

  if (category && category !== 'all') {
    products = products.filter(p => p.category?.toLowerCase() === category.toLowerCase());
  }

  if (search && search.trim() !== '') {
    const q = search.toLowerCase().trim();
    products = products.filter(p =>
      p.name?.toLowerCase().includes(q) ||
      p.code?.toLowerCase().includes(q) ||
      p.description?.toLowerCase().includes(q) ||
      p.category?.toLowerCase().includes(q) ||
      p.fabric?.toLowerCase().includes(q)
    );
  }

  res.json({ success: true, count: products.length, products });
});

// 2c. Submit completed order (simulated instant UPI / Card payment)
app.post('/api/orders', (req, res) => {
  const { items, paymentMethod, customerDetails, amount, status = 'Confirmed', patronEmail, patronId } = req.body;

  if (!items || !items.length) {
    return res.status(400).json({ success: false, error: 'Cart items are required' });
  }

  const orders = readJsonFile(ORDERS_FILE, []);
  const randomSuffix = Math.floor(1000 + Math.random() * 9000);
  const orderId = `VAS-ORD-2026-${randomSuffix}`;
  const transactionId = `TXN-${paymentMethod?.toUpperCase().replace(/[^A-Z0-9]/g, '-') || 'UPI'}-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;

  const email = patronEmail || customerDetails?.email || 'kmbhanucharanreddy@gmail.com';

  const newOrder = {
    orderId,
    transactionId,
    patronEmail: email.toLowerCase(),
    patronId: patronId || 'patron_user',
    items,
    amount: amount || items.reduce((acc, it) => acc + (it.price * (it.quantity || 1)), 0),
    paymentMethod: paymentMethod || 'Instant UPI',
    customerDetails: customerDetails || {
      name: 'Bhanu Charan Reddy',
      phone: '+91 94402 09898',
      email: email,
      address: 'Villa 14, Royal Palm Residences, Jubilee Hills, Hyderabad - 500033'
    },
    trackingStage: 'Placed',
    status,
    stageHistory: [
      {
        stage: 'Placed',
        timestamp: new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) + ', ' + new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }),
        note: 'Order placed & payment authorized successfully. Reserved with the Vastra Atelier.'
      }
    ],
    estimatedDelivery: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toLocaleDateString('en-IN', {
      day: 'numeric',
      month: 'short',
      year: 'numeric'
    }),
    createdAt: new Date().toISOString()
  };

  orders.unshift(newOrder);
  writeJsonFile(ORDERS_FILE, orders);

  res.status(201).json({
    success: true,
    message: 'Order placed and payment confirmed successfully',
    order: newOrder
  });
});

// 2d. Get single order details
app.get('/api/orders/:id', (req, res) => {
  const { id } = req.params;
  const orders = readJsonFile(ORDERS_FILE, []);
  const order = orders.find(o => o.orderId === id || o.transactionId === id);

  if (!order) {
    return res.status(404).json({ success: false, error: 'Order not found' });
  }

  res.json({ success: true, order });
});

// 2e. Patron Profile: Get profile
app.get('/api/patron/profile', (req, res) => {
  const { email } = req.query;
  const patrons = readJsonFile(PATRONS_FILE, []);
  
  if (!email) {
    return res.json({ success: true, profile: patrons[0] || null });
  }

  const queryEmail = email.toLowerCase().trim();
  let patron = patrons.find(p => p.email?.toLowerCase().trim() === queryEmail);

  if (!patron) {
    // Generate default profile structure
    patron = {
      uid: `patron_${Date.now().toString(36)}`,
      name: queryEmail.split('@')[0].replace(/[._-]/g, ' ').replace(/\b\w/g, l => l.toUpperCase()),
      email: queryEmail,
      phone: '+91 94402 09898',
      address: {
        house: 'Flat 402, Highgrove Suites',
        street: 'Jubilee Hills Road 36',
        city: 'Hyderabad',
        state: 'Telangana',
        pincode: '500033',
        landmark: 'Near Jubilee Club'
      },
      measurements: {
        chest: '40 inches',
        waist: '34 inches',
        kurtaLength: '42 inches',
        shoulder: '18 inches'
      },
      tier: 'Patron Club',
      memberSince: 'October 2026',
      updatedAt: new Date().toISOString()
    };
    patrons.push(patron);
    writeJsonFile(PATRONS_FILE, patrons);
  }

  res.json({ success: true, profile: patron });
});

// 2f. Patron Profile: Save / Update profile
app.post('/api/patron/profile', (req, res) => {
  const { email, name, phone, address, measurements } = req.body;
  if (!email) {
    return res.status(400).json({ success: false, error: 'Email is required' });
  }

  const patrons = readJsonFile(PATRONS_FILE, []);
  const queryEmail = email.toLowerCase().trim();
  const index = patrons.findIndex(p => p.email?.toLowerCase().trim() === queryEmail);

  let updatedProfile;
  if (index !== -1) {
    updatedProfile = {
      ...patrons[index],
      name: name || patrons[index].name,
      phone: phone || patrons[index].phone,
      address: address ? { ...patrons[index].address, ...address } : patrons[index].address,
      measurements: measurements ? { ...patrons[index].measurements, ...measurements } : patrons[index].measurements,
      updatedAt: new Date().toISOString()
    };
    patrons[index] = updatedProfile;
  } else {
    updatedProfile = {
      uid: `patron_${Date.now().toString(36)}`,
      email: queryEmail,
      name: name || queryEmail.split('@')[0],
      phone: phone || '+91 94402 09898',
      address: address || {},
      measurements: measurements || {},
      tier: 'Patron Club',
      memberSince: 'October 2026',
      updatedAt: new Date().toISOString()
    };
    patrons.push(updatedProfile);
  }

  writeJsonFile(PATRONS_FILE, patrons);
  res.json({ success: true, message: 'Profile updated successfully', profile: updatedProfile });
});

// 2f-b. Patron Wishlist: Cross-device sync helpers & routes (GET / PUT / POST merge)
const VALID_WISHLIST_SIZES = new Set(['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL']);

function sanitizeWishlistItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rawId = String(raw.id || raw.code || '').trim().replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 128);
  if (!rawId) return null;

  const salePrice = Math.min(10000000, Math.max(0, Number(raw.salePrice ?? raw.price) || 0));
  const regularPrice = Math.min(10000000, Math.max(salePrice, Number(raw.regularPrice) || salePrice));
  const discountPercent = Math.min(95, Math.max(0, Math.round(Number(raw.discountPercent) || 0)));
  const rawSize = String(raw.selectedSize || 'M').trim().toUpperCase();
  const selectedSize = VALID_WISHLIST_SIZES.has(rawSize) ? rawSize : 'M';
  const rawImage = String(raw.image || '/src/assets/images/vastra_hero_festive_1795856807350.jpg').trim().slice(0, 500);
  const safeImage = isSafeImageUrl(rawImage) ? rawImage : '/src/assets/images/vastra_hero_festive_1795856807350.jpg';
  const savedAtNum = Number(raw.savedAt);

  return {
    id: rawId,
    code: String(raw.code || rawId.toUpperCase()).trim().slice(0, 64) || 'VAS-GEN',
    name: String(raw.name || 'Vastra Ensemble').trim().slice(0, 200) || 'Vastra Ensemble',
    salePrice,
    regularPrice,
    discountPercent,
    image: safeImage,
    silhouette: String(raw.silhouette || raw.category || 'Suit Sets').trim().slice(0, 100) || 'Suit Sets',
    fabric: String(raw.fabric || 'Chanderi').trim().slice(0, 120) || 'Chanderi',
    craft: String(raw.craft || 'Embroidered').trim().slice(0, 120) || 'Embroidered',
    selectedSize,
    savedAt: Number.isFinite(savedAtNum) && savedAtNum > 0 ? savedAtNum : Date.now()
  };
}

function sanitizeWishlistArray(items) {
  if (!Array.isArray(items)) return [];
  const seen = new Set();
  const clean = [];
  for (const raw of items) {
    if (clean.length >= 100) break;
    const item = sanitizeWishlistItem(raw);
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    clean.push(item);
  }
  return clean;
}

function findOrCreatePatronRecord(patrons, rawEmail) {
  const queryEmail = String(rawEmail || '').toLowerCase().trim();
  let idx = patrons.findIndex(p => p.email?.toLowerCase().trim() === queryEmail);
  if (idx === -1) {
    const created = {
      uid: `patron_${Date.now().toString(36)}`,
      name: queryEmail.split('@')[0].replace(/[._-]/g, ' ').replace(/\b\w/g, l => l.toUpperCase()),
      email: queryEmail,
      phone: '+91 94402 09898',
      address: {},
      measurements: {},
      wishlist: [],
      tier: 'Patron Club',
      memberSince: 'October 2026',
      updatedAt: new Date().toISOString()
    };
    patrons.push(created);
    idx = patrons.length - 1;
  }
  if (!Array.isArray(patrons[idx].wishlist)) {
    patrons[idx].wishlist = [];
  }
  return idx;
}

app.get('/api/patron/wishlist', (req, res) => {
  const email = String(req.query?.email || '').toLowerCase().trim();
  if (!email || !email.includes('@')) {
    return res.status(400).json({ success: false, error: 'Valid patron email is required.' });
  }
  const patrons = readJsonFile(PATRONS_FILE, []);
  const patron = patrons.find(p => p.email?.toLowerCase().trim() === email);
  const items = sanitizeWishlistArray(patron?.wishlist || []);
  res.json({ success: true, count: items.length, items });
});

app.put('/api/patron/wishlist', (req, res) => {
  const email = String(req.body?.email || '').toLowerCase().trim();
  if (!email || !email.includes('@')) {
    return res.status(400).json({ success: false, error: 'Valid patron email is required.' });
  }
  const cleanItems = sanitizeWishlistArray(req.body?.items);
  const patrons = readJsonFile(PATRONS_FILE, []);
  const idx = findOrCreatePatronRecord(patrons, email);
  patrons[idx].wishlist = cleanItems;
  patrons[idx].updatedAt = new Date().toISOString();
  writeJsonFile(PATRONS_FILE, patrons);
  res.json({ success: true, count: cleanItems.length, items: cleanItems });
});

app.post('/api/patron/wishlist/merge', (req, res) => {
  const email = String(req.body?.email || '').toLowerCase().trim();
  if (!email || !email.includes('@')) {
    return res.status(400).json({ success: false, error: 'Valid patron email is required.' });
  }
  const guestItems = sanitizeWishlistArray(req.body?.guestItems || req.body?.items);
  const patrons = readJsonFile(PATRONS_FILE, []);
  const idx = findOrCreatePatronRecord(patrons, email);
  const existingItems = sanitizeWishlistArray(patrons[idx].wishlist);

  const mergedMap = new Map();
  existingItems.forEach(item => mergedMap.set(item.id, item));

  let mergedCount = 0;
  for (const guestItem of guestItems) {
    if (!mergedMap.has(guestItem.id)) {
      if (mergedMap.size < 100) {
        mergedMap.set(guestItem.id, guestItem);
        mergedCount += 1;
      }
    } else {
      const prev = mergedMap.get(guestItem.id);
      if ((guestItem.savedAt || 0) > (prev.savedAt || 0)) {
        mergedMap.set(guestItem.id, {
          ...prev,
          selectedSize: guestItem.selectedSize || prev.selectedSize,
          savedAt: guestItem.savedAt
        });
      }
    }
  }

  const merged = Array.from(mergedMap.values()).sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
  patrons[idx].wishlist = merged;
  patrons[idx].updatedAt = new Date().toISOString();
  writeJsonFile(PATRONS_FILE, patrons);

  res.json({
    success: true,
    mergedCount,
    count: merged.length,
    items: merged
  });
});

// 2g. Patron Orders: Get orders for authenticated patron
app.get('/api/patron/orders', (req, res) => {
  const { email } = req.query;
  const orders = readJsonFile(ORDERS_FILE, []).map(normalizeOrderRecord);

  if (!email || email === 'all') {
    return res.json({ success: true, count: orders.length, orders });
  }

  const qEmail = email.toLowerCase().trim();
  const patronOrders = orders.filter(o =>
    o.patronEmail?.toLowerCase() === qEmail ||
    o.customerDetails?.email?.toLowerCase() === qEmail ||
    // For demo convenience, if patron is Bhanu, match any order with his phone or name
    (qEmail.includes('bhanu') && (o.customerDetails?.name?.toLowerCase().includes('bhanu') || o.customerDetails?.phone?.includes('94402')))
  );

  res.json({ success: true, count: patronOrders.length, orders: patronOrders });
});

// 2h. Patron Order: Advance 4-stage tracking state (Placed -> Atelier Tailoring -> Dispatched -> Delivered)
app.post('/api/patron/orders/:id/advance', (req, res) => {
  const { id } = req.params;
  const orders = readJsonFile(ORDERS_FILE, []);
  const order = orders.find(o => o.orderId === id || o.transactionId === id);

  if (!order) {
    return res.status(404).json({ success: false, error: 'Order not found' });
  }

  const stages = ['Placed', 'Atelier Tailoring', 'Dispatched', 'Delivered'];
  const currentIdx = stages.indexOf(order.trackingStage || 'Placed');
  const nextIdx = (currentIdx + 1) % stages.length;
  const nextStage = stages[nextIdx];

  const nowString = new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) + ', ' + new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });

  const notesMap = {
    'Placed': 'Order placed & payment authorized successfully. Reserved with the Vastra Atelier.',
    'Atelier Tailoring': 'Garment hand-cut and assigned to master artisan. Zari and zardozi detailing underway.',
    'Dispatched': 'Hand-inspected, packed in luxury garment chamber, handed to white-glove insured courier.',
    'Delivered': 'Delivered in person and signed by recipient. We hope the ensemble graces your occasion beautifully.'
  };

  order.trackingStage = nextStage;
  if (!order.stageHistory) order.stageHistory = [];
  order.stageHistory.push({
    stage: nextStage,
    timestamp: nowString,
    note: notesMap[nextStage]
  });

  writeJsonFile(ORDERS_FILE, orders);
  res.json({ success: true, message: `Order tracking updated to ${nextStage}`, order });
});

// 3. Get catalog categories with metadata
app.get('/api/catalog/categories', (req, res) => {
  const { gender, occasion } = req.query;
  let categories = readJsonFile(CATEGORIES_FILE, []);

  if (gender && gender !== 'all') {
    categories = categories.filter(c => c.gender?.toLowerCase() === gender.toLowerCase());
  }

  if (occasion && occasion !== 'all') {
    categories = categories.filter(c =>
      c.applicableOccasions?.some(occ => occ.toLowerCase() === occasion.toLowerCase())
    );
  }

  categories.sort((a, b) => (a.displayOrder || 0) - (b.displayOrder || 0));
  res.json({ success: true, count: categories.length, categories });
});

// 3b. Get single category by id or slug
app.get('/api/catalog/categories/:id', (req, res) => {
  const { id } = req.params;
  const categories = readJsonFile(CATEGORIES_FILE, []);
  const category = categories.find(c => c.id === id || c.slug === id.toLowerCase());

  if (!category) {
    return res.status(404).json({ success: false, error: 'Category not found' });
  }

  res.json({ success: true, category });
});

// 4. Get catalog PDFs
app.get('/api/catalog/catalogs', (req, res) => {
  const catalogs = readJsonFile(CATALOGS_FILE, []);
  res.json({ success: true, count: catalogs.length, catalogs });
});

// 4. Get import and audit report
app.get('/api/catalog/report', (req, res) => {
  const report = readJsonFile(REPORT_FILE, { status: 'Not available' });
  res.json({ success: true, report });
});

// 5. Submit customer inquiry
app.post('/api/catalog/inquiries', (req, res) => {
  const { customerName, contactNumber, email, productId, productName, productCode, requestedSize, requestedColor, message } = req.body;

  if (!customerName || (!contactNumber && !email)) {
    return res.status(400).json({ success: false, error: 'Name and contact info (phone or email) are required.' });
  }

  const inquiries = readJsonFile(INQUIRIES_FILE, []);
  const newInquiry = {
    id: `INQ-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 1000)}`,
    customerName: customerName.trim(),
    contactNumber: contactNumber ? contactNumber.trim() : '',
    email: email ? email.trim() : '',
    productId: productId || '',
    productName: productName || 'General Inquiry',
    productCode: productCode || 'VAS-GEN',
    requestedSize: requestedSize || 'Made-to-Measure',
    requestedColor: requestedColor || 'As Shown',
    message: message ? message.trim() : '',
    status: 'New',
    createdAt: new Date().toISOString()
  };

  inquiries.unshift(newInquiry);
  writeJsonFile(INQUIRIES_FILE, inquiries);

  res.status(201).json({ success: true, message: 'Inquiry received successfully', inquiry: newInquiry });
});

// ================= ADMIN AUTHENTICATION ROUTES =================

// Check admin gate state & optional active session (leaks zero operational data)
app.get('/api/admin/auth/status', (req, res) => {
  const envPasscode = (process.env.VASTRA_ADMIN_PASSCODE || '').trim();
  const storedRecord = getStoredAdminPasscodeRecord();
  const hasPasscode = Boolean(envPasscode || storedRecord);

  const token = extractBearerToken(req);
  let authenticated = false;
  let admin = null;
  let remainingIdleMs = 0;

  if (token) {
    const check = verifyAdminToken(token, false);
    if (check.valid) {
      authenticated = true;
      admin = {
        email: check.session.email,
        name: check.session.name,
        picture: check.session.picture,
        authMethod: check.session.authMethod
      };
      remainingIdleMs = check.remainingIdleMs;
    }
  }

  res.json({
    success: true,
    authenticated,
    admin,
    remainingIdleMs,
    idleTimeoutMs: ADMIN_IDLE_TIMEOUT_MS,
    passcodeConfigured: hasPasscode,
    needsFirstRunClaim: !hasPasscode,
    googleClientId: GOOGLE_OAUTH_CLIENT_ID
  });
});

// Expose safe public web Firebase client config loaded from firebase-applet-config.json
function servePublicFirebaseConfig(req, res) {
  const cfg = loadFirebaseAppletConfig();
  if (!cfg) {
    return res.status(503).json({ success: false, error: 'Firebase client configuration unavailable.' });
  }
  res.json({ success: true, config: cfg });
}

app.get('/api/firebase-config', servePublicFirebaseConfig);
app.get('/api/admin/firebase-config', servePublicFirebaseConfig);

// Verify Firebase Auth ID Token strictly on the server via Google Identity Toolkit
app.post('/api/admin/auth/firebase', async (req, res) => {
  const ip = getClientIp(req);
  const { idToken } = req.body || {};

  if (!idToken || typeof idToken !== 'string') {
    appendAuditLog({
      eventType: 'LOGIN_ATTEMPT',
      outcome: 'DENIED',
      actorEmail: 'missing-firebase-token',
      detail: 'Firebase Google Sign-In attempted without ID token.',
      ip
    });
    return res.status(403).json({
      success: false,
      error: 'Unauthorized Atelier Access — Valid Firebase Sign-In token required.'
    });
  }

  const firebaseCfg = loadFirebaseAppletConfig();
  if (!firebaseCfg?.apiKey) {
    return res.status(503).json({
      success: false,
      error: 'Firebase authentication service is not configured.'
    });
  }

  try {
    const lookupRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseCfg.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken })
      }
    );

    if (!lookupRes.ok) {
      appendAuditLog({
        eventType: 'LOGIN_ATTEMPT',
        outcome: 'DENIED',
        actorEmail: 'invalid-firebase-token',
        detail: `Firebase accounts:lookup rejected ID token (HTTP ${lookupRes.status}).`,
        ip
      });
      return res.status(403).json({
        success: false,
        error: 'Firebase ID token verification failed. Please sign in again.'
      });
    }

    const lookupData = await lookupRes.json();
    const fbUser = Array.isArray(lookupData?.users) ? lookupData.users[0] : null;
    const tokenEmail = String(fbUser?.email || '').toLowerCase().trim();
    const emailVerified = fbUser?.emailVerified === true;

    if (!fbUser || !emailVerified) {
      appendAuditLog({
        eventType: 'LOGIN_ATTEMPT',
        outcome: 'DENIED',
        actorEmail: tokenEmail || 'unverified-firebase',
        detail: 'Firebase account failed email verification check.',
        ip
      });
      return res.status(403).json({
        success: false,
        error: 'Unauthorized Atelier Access — Verified Chief Curator Google account required.'
      });
    }

    if (tokenEmail !== ADMIN_WHITELIST_EMAIL) {
      appendAuditLog({
        eventType: 'LOGIN_ATTEMPT',
        outcome: 'DENIED',
        actorEmail: tokenEmail || 'unknown',
        detail: 'Blocked non-whitelisted Firebase Google account from accessing Atelier Admin.',
        ip
      });
      return res.status(403).json({
        success: false,
        error: 'Unauthorized Atelier Access — Restricted to Chief Curator.'
      });
    }

    const { token, session } = createAdminSession(tokenEmail, 'Firebase Google Sign-In', {
      name: fbUser.displayName || 'Bhanu Charan Reddy',
      picture: fbUser.photoUrl || ''
    });

    appendAuditLog({
      eventType: 'LOGIN_SUCCESS',
      outcome: 'GRANTED',
      actorEmail: session.email,
      detail: 'Chief Curator verified via Firebase Google Sign-In (Firestore Audit Sync active).',
      ip
    });

    return res.json({
      success: true,
      token,
      idleTimeoutMs: ADMIN_IDLE_TIMEOUT_MS,
      admin: {
        email: session.email,
        name: session.name,
        picture: session.picture,
        authMethod: session.authMethod
      }
    });
  } catch (err) {
    console.error('Firebase token verification error:', err.message);
    appendAuditLog({
      eventType: 'LOGIN_ATTEMPT',
      outcome: 'ERROR',
      actorEmail: 'firebase-verify-error',
      detail: 'Unable to reach Firebase token verification service.',
      ip
    });
    return res.status(503).json({
      success: false,
      error: 'Unable to verify Firebase Sign-In right now. You may use the Chief Curator passcode fallback.'
    });
  }
});

// Verify Google Sign-In ID Token strictly on the server
app.post('/api/admin/auth/google', async (req, res) => {
  const ip = getClientIp(req);
  const { credential } = req.body || {};

  if (!credential || typeof credential !== 'string') {
    appendAuditLog({
      eventType: 'LOGIN_ATTEMPT',
      outcome: 'DENIED',
      actorEmail: 'missing-token',
      detail: 'Google Sign-In attempted without ID token credential.',
      ip
    });
    return res.status(403).json({
      success: false,
      error: 'Unauthorized Atelier Access — Valid Google Sign-In token required.'
    });
  }

  try {
    const verifyRes = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`);
    if (!verifyRes.ok) {
      appendAuditLog({
        eventType: 'LOGIN_ATTEMPT',
        outcome: 'DENIED',
        actorEmail: 'invalid-google-jwt',
        detail: `Google tokeninfo rejected credential (HTTP ${verifyRes.status}).`,
        ip
      });
      return res.status(403).json({
        success: false,
        error: 'Google ID token verification failed. Please sign in again.'
      });
    }

    const payload = await verifyRes.json();
    const audMatches = payload.aud === GOOGLE_OAUTH_CLIENT_ID;
    const emailVerified = payload.email_verified === true || payload.email_verified === 'true';
    const tokenEmail = String(payload.email || '').toLowerCase().trim();
    const notExpired = payload.exp && Number(payload.exp) * 1000 > Date.now();

    if (!audMatches || !emailVerified || !notExpired) {
      appendAuditLog({
        eventType: 'LOGIN_ATTEMPT',
        outcome: 'DENIED',
        actorEmail: tokenEmail || 'unverified-google',
        detail: 'Google token failed audience, email verification, or expiry check.',
        ip
      });
      return res.status(403).json({
        success: false,
        error: 'Unauthorized Atelier Access — Google credential failed security verification.'
      });
    }

    if (tokenEmail !== ADMIN_WHITELIST_EMAIL) {
      appendAuditLog({
        eventType: 'LOGIN_ATTEMPT',
        outcome: 'DENIED',
        actorEmail: tokenEmail || 'unknown',
        detail: 'Blocked non-whitelisted Google account from accessing Atelier Admin.',
        ip
      });
      return res.status(403).json({
        success: false,
        error: 'Unauthorized Atelier Access — Restricted to Chief Curator.'
      });
    }

    const { token, session } = createAdminSession(tokenEmail, 'Google Sign-In', {
      name: payload.name || 'Bhanu Charan Reddy',
      picture: payload.picture || ''
    });

    appendAuditLog({
      eventType: 'LOGIN_SUCCESS',
      outcome: 'GRANTED',
      actorEmail: session.email,
      detail: 'Chief Curator verified via Google Sign-In ID token.',
      ip
    });

    return res.json({
      success: true,
      token,
      idleTimeoutMs: ADMIN_IDLE_TIMEOUT_MS,
      admin: {
        email: session.email,
        name: session.name,
        picture: session.picture,
        authMethod: session.authMethod
      }
    });
  } catch (err) {
    console.error('Google token verification error:', err.message);
    appendAuditLog({
      eventType: 'LOGIN_ATTEMPT',
      outcome: 'ERROR',
      actorEmail: 'google-verify-error',
      detail: 'Network or verification error validating Google ID token.',
      ip
    });
    return res.status(503).json({
      success: false,
      error: 'Unable to reach Google verification service. Use Chief Curator Passcode fallback.'
    });
  }
});

// One-time first-run Chief Curator passcode setup (locked once claimed or if env var is set)
app.post('/api/admin/auth/claim', (req, res) => {
  const ip = getClientIp(req);
  const envPasscode = (process.env.VASTRA_ADMIN_PASSCODE || '').trim();
  const existingRecord = getStoredAdminPasscodeRecord();

  if (envPasscode || existingRecord) {
    return res.status(409).json({
      success: false,
      error: 'Chief Curator passcode is already configured. Please sign in.'
    });
  }

  const { email, passcode } = req.body || {};
  const normalizedEmail = String(email || '').toLowerCase().trim();

  if (normalizedEmail !== ADMIN_WHITELIST_EMAIL) {
    appendAuditLog({
      eventType: 'PASSCODE_CLAIM_DENIED',
      outcome: 'DENIED',
      actorEmail: normalizedEmail || 'unknown',
      detail: 'Blocked passcode claim attempt for non-whitelisted email.',
      ip
    });
    return res.status(403).json({
      success: false,
      error: 'Unauthorized Atelier Access — Restricted to Chief Curator.'
    });
  }

  if (!passcode || typeof passcode !== 'string' || passcode.trim().length < 8) {
    return res.status(400).json({
      success: false,
      error: 'Passcode must be at least 8 characters long.'
    });
  }

  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(passcode.trim(), salt, 64).toString('hex');
  writeJsonFile(ADMIN_CRED_FILE, {
    email: ADMIN_WHITELIST_EMAIL,
    salt,
    hash,
    claimedAt: new Date().toISOString()
  });

  const { token, session } = createAdminSession(ADMIN_WHITELIST_EMAIL, 'Chief Curator Passcode');

  appendAuditLog({
    eventType: 'PASSCODE_CLAIMED',
    outcome: 'GRANTED',
    actorEmail: session.email,
    detail: 'Initial Chief Curator fallback passcode claimed and hashed on server.',
    ip
  });

  res.status(201).json({
    success: true,
    token,
    idleTimeoutMs: ADMIN_IDLE_TIMEOUT_MS,
    admin: {
      email: session.email,
      name: session.name,
      picture: '',
      authMethod: session.authMethod
    }
  });
});

// Verify Chief Curator server-side passcode fallback
app.post('/api/admin/auth/passcode', (req, res) => {
  const ip = getClientIp(req);
  const { email, passcode } = req.body || {};
  const normalizedEmail = String(email || '').toLowerCase().trim();

  if (normalizedEmail !== ADMIN_WHITELIST_EMAIL) {
    appendAuditLog({
      eventType: 'LOGIN_ATTEMPT',
      outcome: 'DENIED',
      actorEmail: normalizedEmail || 'unknown',
      detail: 'Blocked passcode login for non-whitelisted email.',
      ip
    });
    return res.status(403).json({
      success: false,
      error: 'Unauthorized Atelier Access — Restricted to Chief Curator.'
    });
  }

  if (!passcode || typeof passcode !== 'string') {
    return res.status(400).json({ success: false, error: 'Passcode is required.' });
  }

  const envPasscode = (process.env.VASTRA_ADMIN_PASSCODE || '').trim();
  const storedRecord = getStoredAdminPasscodeRecord();

  if (!envPasscode && !storedRecord) {
    return res.status(409).json({
      success: false,
      error: 'No passcode configured yet. Complete first-run Chief Curator setup.',
      needsFirstRunClaim: true
    });
  }

  const valid = envPasscode
    ? verifyEnvPasscode(passcode.trim(), envPasscode)
    : verifyScryptPasscode(passcode.trim(), storedRecord);

  if (!valid) {
    appendAuditLog({
      eventType: 'LOGIN_ATTEMPT',
      outcome: 'DENIED',
      actorEmail: normalizedEmail,
      detail: 'Incorrect Chief Curator passcode entered.',
      ip
    });
    return res.status(403).json({
      success: false,
      error: 'Invalid Chief Curator passcode.'
    });
  }

  const { token, session } = createAdminSession(ADMIN_WHITELIST_EMAIL, 'Chief Curator Passcode');

  appendAuditLog({
    eventType: 'LOGIN_SUCCESS',
    outcome: 'GRANTED',
    actorEmail: session.email,
    detail: 'Chief Curator verified via server passcode fallback.',
    ip
  });

  res.json({
    success: true,
    token,
    idleTimeoutMs: ADMIN_IDLE_TIMEOUT_MS,
    admin: {
      email: session.email,
      name: session.name,
      picture: '',
      authMethod: session.authMethod
    }
  });
});

// Explicit Lock / Sign Out endpoint
app.post('/api/admin/auth/logout', (req, res) => {
  const token = extractBearerToken(req);
  const ip = getClientIp(req);
  const reason = req.body?.reason === 'timeout' ? 'SESSION_TIMEOUT' : 'LOGOUT';

  if (token) {
    const check = verifyAdminToken(token, false);
    if (check.valid) {
      activeAdminSessions.delete(check.session.jti);
      appendAuditLog({
        eventType: reason,
        outcome: 'LOCKED',
        actorEmail: check.session.email,
        detail: reason === 'SESSION_TIMEOUT'
          ? 'Admin session locked automatically after 15 minutes of inactivity.'
          : 'Chief Curator explicitly locked and signed out of Atelier Admin.',
        ip
      });
    }
  }

  res.json({ success: true, message: 'Admin session locked.' });
});

// ================= PROTECTED ADMIN API ROUTES (403 IF NOT CHIEF CURATOR) =================

// Admin KPI Overview
app.get('/api/admin/overview', requireAdminAuth, (req, res) => {
  const orders = readJsonFile(ORDERS_FILE, []).map(normalizeOrderRecord);
  const patrons = readJsonFile(PATRONS_FILE, []);
  const festive = readJsonFile(FESTIVE_FILE, []);
  const catalog = readJsonFile(PRODUCTS_FILE, []);
  const inquiries = readJsonFile(INQUIRIES_FILE, []);
  const materials = readJsonFile(RAW_MATERIALS_FILE, []).map(normalizeMaterialRecord);

  const totalRevenue = orders.reduce((sum, o) => sum + (Number(o.amount) || 0), 0);
  const totalCollected = orders.reduce((sum, o) => sum + (Number(o.advanceAmount) || 0), 0);
  const totalBalanceDue = orders.reduce((sum, o) => sum + (Number(o.balanceDue) || 0), 0);
  const activeTailoring = orders.filter(o => o.trackingStage === 'Atelier Tailoring').length;
  const pendingDispatches = orders.filter(o =>
    !o.trackingStage || o.trackingStage === 'Placed' || o.trackingStage === 'Atelier Tailoring'
  ).length;
  const dispatchedCount = orders.filter(o => o.trackingStage === 'Dispatched').length;
  const deliveredCount = orders.filter(o => o.trackingStage === 'Delivered').length;

  const festiveOutOfStock = festive.filter(p => p.published === false || p.inStock === false || (typeof p.stock === 'number' && p.stock <= 0)).length;
  const catalogHidden = catalog.filter(p => p.published === false || p.inStock === false).length;
  const openInquiries = inquiries.filter(i => i.status !== 'Completed' && i.status !== 'Archived').length;
  const lowStockMaterialsCount = materials.filter(m => m.isLowStock).length;

  res.json({
    success: true,
    metrics: {
      totalRevenue,
      totalCollected,
      totalBalanceDue,
      totalOrders: orders.length,
      activeTailoring,
      pendingDispatches,
      dispatchedCount,
      deliveredCount,
      totalPatrons: patrons.length,
      festiveCount: festive.length,
      catalogCount: catalog.length,
      unavailableCount: festiveOutOfStock + catalogHidden,
      openInquiries,
      materialsCount: materials.length,
      lowStockMaterialsCount
    }
  });
});

// Admin Orders (joined with Patron Sizing Vault & normalized bespoke fields)
app.get('/api/admin/orders', requireAdminAuth, (req, res) => {
  const { stage, artisan, search } = req.query;
  const orders = readJsonFile(ORDERS_FILE, []).map(normalizeOrderRecord);
  const patrons = readJsonFile(PATRONS_FILE, []);

  const patronByEmail = new Map();
  patrons.forEach(p => {
    if (p.email) patronByEmail.set(p.email.toLowerCase().trim(), p);
  });

  let enriched = orders.map(order => {
    const email = (order.patronEmail || order.customerDetails?.email || '').toLowerCase().trim();
    const matchedPatron = patronByEmail.get(email) || null;
    return {
      ...order,
      patronEmail: email || 'unknown',
      patronMeasurements: matchedPatron?.measurements || null,
      patronTier: matchedPatron?.tier || 'Patron Club'
    };
  });

  if (stage && stage !== 'all') {
    enriched = enriched.filter(o => o.trackingStage.toLowerCase() === String(stage).toLowerCase());
  }

  if (artisan && artisan !== 'all') {
    enriched = enriched.filter(o => (o.assignedArtisan || 'Unassigned').toLowerCase() === String(artisan).toLowerCase());
  }

  if (search && String(search).trim() !== '') {
    const q = String(search).toLowerCase().trim();
    enriched = enriched.filter(o =>
      o.orderId?.toLowerCase().includes(q) ||
      o.transactionId?.toLowerCase().includes(q) ||
      o.customerDetails?.name?.toLowerCase().includes(q) ||
      o.patronEmail?.toLowerCase().includes(q) ||
      o.assignedArtisan?.toLowerCase().includes(q) ||
      o.awbNumber?.toLowerCase().includes(q) ||
      o.courierPartner?.toLowerCase().includes(q) ||
      o.customerDetails?.address?.toLowerCase().includes(q) ||
      o.items?.some(it => it.name?.toLowerCase().includes(q) || it.code?.toLowerCase().includes(q))
    );
  }

  res.json({ success: true, count: enriched.length, orders: enriched });
});

// Admin Update Order Stage, Artisan, Sub-Stage, Fitting, Payment Split & Courier/AWB
app.patch('/api/admin/orders/:id', requireAdminAuth, (req, res) => {
  const { id } = req.params;
  const {
    trackingStage,
    note,
    estimatedDelivery,
    assignedArtisan,
    tailoringSubStage,
    fittingDate,
    fittingStatus,
    paymentStatus,
    advanceAmount,
    courierPartner,
    awbNumber,
    dispatchBalanceOverride
  } = req.body || {};

  if (!trackingStage || !VALID_TRACKING_STAGES.includes(trackingStage)) {
    return res.status(400).json({
      success: false,
      error: `Invalid tracking stage. Must be one of: ${VALID_TRACKING_STAGES.join(', ')}`
    });
  }

  if (tailoringSubStage !== undefined && !VALID_TAILORING_SUBSTAGES.includes(tailoringSubStage)) {
    return res.status(400).json({
      success: false,
      error: `Invalid tailoring sub-stage. Must be one of: ${VALID_TAILORING_SUBSTAGES.join(', ')}`
    });
  }

  if (fittingStatus !== undefined && !VALID_FITTING_STATUSES.includes(fittingStatus)) {
    return res.status(400).json({
      success: false,
      error: `Invalid fitting status. Must be one of: ${VALID_FITTING_STATUSES.join(', ')}`
    });
  }

  if (paymentStatus !== undefined && !VALID_PAYMENT_STATUSES.includes(paymentStatus)) {
    return res.status(400).json({
      success: false,
      error: `Invalid payment status. Must be one of: ${VALID_PAYMENT_STATUSES.join(', ')}`
    });
  }

  if (courierPartner !== undefined && !VALID_COURIER_PARTNERS.includes(String(courierPartner).trim())) {
    return res.status(400).json({
      success: false,
      error: 'Invalid courier partner.'
    });
  }

  const orders = readJsonFile(ORDERS_FILE, []);
  const orderIndex = orders.findIndex(o => o.orderId === id || o.transactionId === id);

  if (orderIndex === -1) {
    return res.status(404).json({ success: false, error: 'Order not found.' });
  }

  const current = normalizeOrderRecord(orders[orderIndex]);
  const prevStage = current.trackingStage;
  const prevArtisan = current.assignedArtisan;
  const amount = current.amount;

  const nextPaymentStatus = paymentStatus !== undefined ? paymentStatus : current.paymentStatus;
  let nextAdvance = current.advanceAmount;
  if (nextPaymentStatus === 'Paid in Full') {
    nextAdvance = amount;
  } else if (advanceAmount !== undefined && advanceAmount !== '' && Number.isFinite(Number(advanceAmount))) {
    nextAdvance = Math.min(amount, Math.max(0, Math.round(Number(advanceAmount))));
  } else if (nextPaymentStatus === '50% Advance Paid') {
    nextAdvance = Math.round(amount * 0.5);
  } else if (nextPaymentStatus === 'Balance Due' && nextAdvance >= amount) {
    nextAdvance = 0;
  }

  let nextBalanceDue = Math.max(0, amount - nextAdvance);
  let resolvedPaymentStatus = nextPaymentStatus;
  if (nextBalanceDue <= 0 && amount > 0) {
    resolvedPaymentStatus = 'Paid in Full';
    nextAdvance = amount;
    nextBalanceDue = 0;
  }

  const overrideFlag = Boolean(dispatchBalanceOverride);
  if (trackingStage === 'Dispatched' && nextBalanceDue > 0 && !overrideFlag) {
    return res.status(409).json({
      success: false,
      code: 'BALANCE_DUE_OVERRIDE_REQUIRED',
      error: `Order has ₹${nextBalanceDue.toLocaleString('en-IN')} balance due. Confirm Chief Curator Dispatch Override to proceed.`
    });
  }

  const nowString =
    new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) +
    ', ' +
    new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });

  const defaultNotes = {
    'Placed': 'Order confirmed and reserved with the Vastra Atelier.',
    'Atelier Tailoring': 'Garment assigned to master artisan for bespoke tailoring and hand-guided zardozi detailing.',
    'Dispatched': 'Quality-inspected, packed in cedar garment chamber, and handed to insured white-glove courier.',
    'Delivered': 'Delivered in person and signed by patron.'
  };

  const finalNote = (typeof note === 'string' && note.trim())
    ? note.trim().slice(0, 500)
    : defaultNotes[trackingStage];

  const nextArtisan = typeof assignedArtisan === 'string' && assignedArtisan.trim()
    ? assignedArtisan.trim().slice(0, 120)
    : current.assignedArtisan;
  const nextSubStage = tailoringSubStage !== undefined ? tailoringSubStage : current.tailoringSubStage;
  const nextFittingDate = typeof fittingDate === 'string' ? fittingDate.trim().slice(0, 32) : current.fittingDate;
  const nextFittingStatus = fittingStatus !== undefined ? fittingStatus : current.fittingStatus;
  const nextCourier = courierPartner !== undefined ? String(courierPartner).trim().slice(0, 64) : current.courierPartner;
  const nextAwb = awbNumber !== undefined ? String(awbNumber).trim().slice(0, 100) : current.awbNumber;

  const updatedOrder = {
    ...current,
    trackingStage,
    status: trackingStage === 'Delivered' ? 'Completed' : 'In Progress',
    assignedArtisan: nextArtisan,
    tailoringSubStage: nextSubStage,
    fittingDate: nextFittingDate,
    fittingStatus: nextFittingStatus,
    paymentStatus: resolvedPaymentStatus,
    advanceAmount: nextAdvance,
    balanceDue: nextBalanceDue,
    courierPartner: nextCourier,
    awbNumber: nextAwb,
    dispatchBalanceOverride: trackingStage === 'Dispatched' && nextBalanceDue > 0 ? overrideFlag : current.dispatchBalanceOverride,
    updatedAt: new Date().toISOString()
  };

  if (typeof estimatedDelivery === 'string' && estimatedDelivery.trim()) {
    updatedOrder.estimatedDelivery = estimatedDelivery.trim().slice(0, 80);
  }
  if (!Array.isArray(updatedOrder.stageHistory)) updatedOrder.stageHistory = [];
  updatedOrder.stageHistory.push({
    stage: trackingStage,
    timestamp: nowString,
    note: finalNote,
    updatedBy: req.admin.email
  });

  orders[orderIndex] = updatedOrder;
  writeJsonFile(ORDERS_FILE, orders);

  // Sync latest order progress + courier/AWB onto the patron's profile record
  const targetEmail = (updatedOrder.patronEmail || updatedOrder.customerDetails?.email || '').toLowerCase().trim();
  if (targetEmail) {
    const patrons = readJsonFile(PATRONS_FILE, []);
    const pIdx = patrons.findIndex(p => p.email?.toLowerCase().trim() === targetEmail);
    if (pIdx !== -1) {
      patrons[pIdx].latestOrderStatus = {
        orderId: updatedOrder.orderId,
        trackingStage,
        courierPartner: updatedOrder.courierPartner,
        awbNumber: updatedOrder.awbNumber,
        note: finalNote,
        updatedAt: updatedOrder.updatedAt
      };
      patrons[pIdx].updatedAt = updatedOrder.updatedAt;
      writeJsonFile(PATRONS_FILE, patrons);
    }
  }

  const ip = getClientIp(req);
  if (nextArtisan !== prevArtisan) {
    appendAuditLog({
      eventType: 'ORDER_ARTISAN_ASSIGNED',
      outcome: 'SUCCESS',
      actorEmail: req.admin.email,
      target: updatedOrder.orderId,
      detail: `Artisan changed: ${prevArtisan} -> ${nextArtisan}`,
      ip
    });
  }

  if (trackingStage === 'Dispatched' && nextBalanceDue > 0 && overrideFlag) {
    appendAuditLog({
      eventType: 'ORDER_DISPATCH_OVERRIDE',
      outcome: 'GRANTED',
      actorEmail: req.admin.email,
      target: updatedOrder.orderId,
      detail: `Chief Curator overrode unpaid balance guard (₹${nextBalanceDue.toLocaleString('en-IN')} due) to dispatch via ${nextCourier || 'Courier TBD'}${nextAwb ? ' · AWB ' + nextAwb : ''}.`,
      ip
    });
  }

  const extraMeta = [
    trackingStage === 'Atelier Tailoring' ? `Sub-Stage: ${nextSubStage}` : '',
    nextCourier || nextAwb ? `Logistics: ${nextCourier || 'Courier'} ${nextAwb ? '(' + nextAwb + ')' : ''}`.trim() : '',
    `Payment: ${resolvedPaymentStatus}`
  ].filter(Boolean).join(' · ');

  appendAuditLog({
    eventType: 'ORDER_STAGE_UPDATED',
    outcome: 'SUCCESS',
    actorEmail: req.admin.email,
    target: updatedOrder.orderId,
    detail: `${prevStage} -> ${trackingStage}${extraMeta ? ' · ' + extraMeta : ''}. Note: "${finalNote}"`,
    ip
  });

  res.json({
    success: true,
    message: `Order ${updatedOrder.orderId} updated to ${trackingStage}.`,
    order: updatedOrder,
    artisanChanged: nextArtisan !== prevArtisan,
    dispatchOverrideUsed: trackingStage === 'Dispatched' && nextBalanceDue > 0 && overrideFlag
  });
});

// Admin Record GST Tax Invoice Generation (assigns invoiceNumber & logs to Security Audit Log)
app.post('/api/admin/orders/:id/invoice-audit', requireAdminAuth, (req, res) => {
  const { id } = req.params;
  const { placeOfSupply = 'Telangana', gstMode = 'IGST 12%' } = req.body || {};

  const orders = readJsonFile(ORDERS_FILE, []);
  const orderIndex = orders.findIndex(o => o.orderId === id || o.transactionId === id);
  if (orderIndex === -1) {
    return res.status(404).json({ success: false, error: 'Order not found.' });
  }

  const order = normalizeOrderRecord(orders[orderIndex]);
  const suffix = String(order.orderId || id).replace(/[^A-Z0-9]/gi, '').slice(-4).toUpperCase() || '0001';
  const invoiceNumber = order.invoiceNumber || `VAS-AP-2627-${suffix}`;

  order.invoiceNumber = invoiceNumber;
  order.updatedAt = new Date().toISOString();
  orders[orderIndex] = order;
  writeJsonFile(ORDERS_FILE, orders);

  const safePlace = String(placeOfSupply || 'Andhra Pradesh').trim().slice(0, 80);
  const safeMode = String(gstMode || 'IGST 12%').trim().slice(0, 60);

  appendAuditLog({
    eventType: 'INVOICE_GENERATED',
    outcome: 'SUCCESS',
    actorEmail: req.admin.email,
    target: order.orderId,
    detail: `Generated GST Tax Invoice ${invoiceNumber} · Place of Supply: ${safePlace} · Tax: ${safeMode} · Total: ₹${order.amount.toLocaleString('en-IN')}`,
    ip: getClientIp(req)
  });

  res.json({ success: true, invoiceNumber, order });
});

// Admin Raw Materials & Fabrics Inventory (GET / POST / PUT / PATCH adjust)
app.get('/api/admin/materials', requireAdminAuth, (req, res) => {
  const materials = readJsonFile(RAW_MATERIALS_FILE, []).map(normalizeMaterialRecord);
  const lowStockCount = materials.filter(m => m.isLowStock).length;
  res.json({ success: true, count: materials.length, lowStockCount, materials });
});

app.post('/api/admin/materials', requireAdminAuth, (req, res) => {
  const { sku, name, category, quantity, unit, lowStockThreshold, supplier } = req.body || {};
  const cleanSku = String(sku || '').trim().toUpperCase().replace(/[^A-Z0-9\-]/g, '').slice(0, 64);
  const cleanName = String(name || '').trim().slice(0, 160);

  if (!cleanSku || !cleanName) {
    return res.status(400).json({ success: false, error: 'Material SKU and Name are required.' });
  }

  const materials = readJsonFile(RAW_MATERIALS_FILE, []);
  const id = `mat-${cleanSku.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`.slice(0, 128);
  if (materials.some(m => m.id === id || m.sku?.toUpperCase() === cleanSku)) {
    return res.status(409).json({ success: false, error: `Material SKU ${cleanSku} already exists.` });
  }

  const created = normalizeMaterialRecord({
    id,
    sku: cleanSku,
    name: cleanName,
    category: String(category || 'Silk Fabrics').trim().slice(0, 80),
    quantity: Math.max(0, Number(quantity) || 0),
    unit: VALID_MATERIAL_UNITS.includes(unit) ? unit : 'meters',
    lowStockThreshold: Math.max(0, Number(lowStockThreshold) || 10),
    supplier: String(supplier || '').trim().slice(0, 160),
    updatedBy: req.admin.email,
    updatedAt: new Date().toISOString()
  });

  materials.unshift(created);
  writeJsonFile(RAW_MATERIALS_FILE, materials);

  appendAuditLog({
    eventType: 'MATERIAL_CREATED',
    outcome: 'SUCCESS',
    actorEmail: req.admin.email,
    target: created.sku,
    detail: `Added raw material "${created.name}" (${created.quantity} ${created.unit}, alert < ${created.lowStockThreshold} ${created.unit})`,
    ip: getClientIp(req)
  });

  res.status(201).json({ success: true, material: created });
});

app.put('/api/admin/materials/:id', requireAdminAuth, (req, res) => {
  const { id } = req.params;
  const updates = req.body || {};
  const materials = readJsonFile(RAW_MATERIALS_FILE, []);
  const idx = materials.findIndex(m => m.id === id || m.sku?.toLowerCase() === id.toLowerCase());

  if (idx === -1) {
    return res.status(404).json({ success: false, error: 'Raw material not found.' });
  }

  const existing = normalizeMaterialRecord(materials[idx]);
  const updated = normalizeMaterialRecord({
    ...existing,
    sku: typeof updates.sku === 'string' && updates.sku.trim()
      ? updates.sku.trim().toUpperCase().replace(/[^A-Z0-9\-]/g, '').slice(0, 64)
      : existing.sku,
    name: typeof updates.name === 'string' && updates.name.trim() ? updates.name.trim() : existing.name,
    category: typeof updates.category === 'string' && updates.category.trim() ? updates.category.trim() : existing.category,
    quantity: updates.quantity !== undefined && updates.quantity !== '' ? Math.max(0, Number(updates.quantity) || 0) : existing.quantity,
    unit: VALID_MATERIAL_UNITS.includes(updates.unit) ? updates.unit : existing.unit,
    lowStockThreshold: updates.lowStockThreshold !== undefined && updates.lowStockThreshold !== ''
      ? Math.max(0, Number(updates.lowStockThreshold) || 0)
      : existing.lowStockThreshold,
    supplier: typeof updates.supplier === 'string' ? updates.supplier.trim() : existing.supplier,
    updatedBy: req.admin.email,
    updatedAt: new Date().toISOString()
  });

  materials[idx] = updated;
  writeJsonFile(RAW_MATERIALS_FILE, materials);

  appendAuditLog({
    eventType: 'MATERIAL_UPDATED',
    outcome: 'SUCCESS',
    actorEmail: req.admin.email,
    target: updated.sku,
    detail: `Updated "${updated.name}": ${updated.quantity} ${updated.unit} (threshold ${updated.lowStockThreshold} ${updated.unit})`,
    ip: getClientIp(req)
  });

  res.json({ success: true, material: updated });
});

app.patch('/api/admin/materials/:id/adjust', requireAdminAuth, (req, res) => {
  const { id } = req.params;
  const { delta } = req.body || {};
  const parsedDelta = Number(delta);
  if (!Number.isFinite(parsedDelta)) {
    return res.status(400).json({ success: false, error: 'Numeric delta is required.' });
  }

  const materials = readJsonFile(RAW_MATERIALS_FILE, []);
  const idx = materials.findIndex(m => m.id === id || m.sku?.toLowerCase() === id.toLowerCase());
  if (idx === -1) {
    return res.status(404).json({ success: false, error: 'Raw material not found.' });
  }

  const existing = normalizeMaterialRecord(materials[idx]);
  const nextQty = Math.max(0, Math.round((existing.quantity + parsedDelta) * 100) / 100);
  const updated = normalizeMaterialRecord({
    ...existing,
    quantity: nextQty,
    updatedBy: req.admin.email,
    updatedAt: new Date().toISOString()
  });

  materials[idx] = updated;
  writeJsonFile(RAW_MATERIALS_FILE, materials);

  appendAuditLog({
    eventType: 'MATERIAL_UPDATED',
    outcome: 'SUCCESS',
    actorEmail: req.admin.email,
    target: updated.sku,
    detail: `Adjusted "${updated.name}" stock (${parsedDelta >= 0 ? '+' : ''}${parsedDelta} ${updated.unit}): ${existing.quantity} -> ${updated.quantity} ${updated.unit}`,
    ip: getClientIp(req)
  });

  res.json({ success: true, material: updated });
});

// Admin Patron Directory & Bespoke Sizing Vault
app.get('/api/admin/patrons', requireAdminAuth, (req, res) => {
  const { search } = req.query;
  const patrons = readJsonFile(PATRONS_FILE, []);
  const orders = readJsonFile(ORDERS_FILE, []);

  let enriched = patrons.map(p => {
    const pEmail = (p.email || '').toLowerCase().trim();
    const pOrders = orders.filter(o =>
      (o.patronEmail || '').toLowerCase().trim() === pEmail ||
      (o.customerDetails?.email || '').toLowerCase().trim() === pEmail
    );
    const totalSpent = pOrders.reduce((sum, o) => sum + (Number(o.amount) || 0), 0);
    return {
      ...p,
      orderCount: pOrders.length,
      totalSpent
    };
  });

  if (search && String(search).trim() !== '') {
    const q = String(search).toLowerCase().trim();
    enriched = enriched.filter(p =>
      p.name?.toLowerCase().includes(q) ||
      p.email?.toLowerCase().includes(q) ||
      p.phone?.toLowerCase().includes(q) ||
      p.address?.city?.toLowerCase().includes(q)
    );
  }

  res.json({ success: true, count: enriched.length, patrons: enriched });
});

// Admin Dual-Collection Inventory (Festive VAS-FST + Clothing Catalog)
app.get('/api/admin/inventory', requireAdminAuth, (req, res) => {
  const festive = readJsonFile(FESTIVE_FILE, []).map(item => ({
    ...item,
    collectionType: 'festive',
    published: item.published !== false,
    inStock: item.inStock !== false && (typeof item.stock !== 'number' || item.stock > 0)
  }));
  const catalog = readJsonFile(PRODUCTS_FILE, []).map(item => ({
    ...item,
    collectionType: 'catalog',
    published: item.published !== false,
    inStock: item.inStock !== false && item.published !== false
  }));

  res.json({
    success: true,
    festiveCount: festive.length,
    catalogCount: catalog.length,
    festive,
    catalog
  });
});

// Admin Create Inventory Item (Festive or Catalog)
app.post('/api/admin/inventory', requireAdminAuth, (req, res) => {
  const {
    collectionType = 'festive',
    code,
    name,
    category,
    occasion,
    price,
    mrp,
    stock,
    image,
    fabric,
    description,
    badge,
    inStock = true,
    published = true
  } = req.body || {};

  if (!['festive', 'catalog'].includes(collectionType)) {
    return res.status(400).json({ success: false, error: 'collectionType must be "festive" or "catalog".' });
  }
  if (!code || !String(code).trim() || !name || !String(name).trim()) {
    return res.status(400).json({ success: false, error: 'Product Code and Title are required.' });
  }
  if (!isSafeImageUrl(image)) {
    return res.status(400).json({ success: false, error: 'Image URL must be a valid relative path or http(s) URL.' });
  }

  const targetFile = collectionType === 'festive' ? FESTIVE_FILE : PRODUCTS_FILE;
  const list = readJsonFile(targetFile, []);
  const cleanCode = String(code).trim().toUpperCase();
  const id = cleanCode.toLowerCase().replace(/[^a-z0-9]+/g, '-');

  if (list.some(item => item.id === id || item.code?.toUpperCase() === cleanCode)) {
    return res.status(409).json({ success: false, error: `An ensemble with code ${cleanCode} already exists.` });
  }

  const parsedPrice = collectionType === 'festive'
    ? (Number(price) || 18500)
    : (price === '' || price === undefined || price === null ? 'Price on Request (Bespoke)' : (isNaN(Number(price)) ? String(price).trim() : Number(price)));

  const created = collectionType === 'festive'
    ? {
        id,
        code: cleanCode,
        name: String(name).trim(),
        category: String(category || 'Royal Sherwanis').trim(),
        collection: 'Vastra Festive Collection',
        price: parsedPrice,
        mrp: Number(mrp) || Math.round(parsedPrice * 1.2),
        gender: 'Men',
        colors: ['Champagne Gold', 'Obsidian'],
        fabric: String(fabric || 'Pure Raw Silk with Hand-Embellished Zardozi').trim(),
        sizes: ['36', '38', '40', '42', '44', '46', 'Custom Fit'],
        image: (image && String(image).trim()) || '/catalog-images/vas-wed-001.jpg',
        description: String(description || 'Handcrafted bespoke Vastra couture ensemble.').trim(),
        badge: String(badge || 'New Arrival').trim(),
        stock: Number.isFinite(Number(stock)) ? Math.max(0, Number(stock)) : (inStock ? 10 : 0),
        inStock: Boolean(inStock),
        published: Boolean(published),
        deliveryDays: '4-6 Business Days',
        createdAt: new Date().toISOString()
      }
    : {
        id,
        code: cleanCode,
        name: String(name).trim(),
        category: String(category || 'Groom Couture').trim(),
        occasion: String(occasion || 'Wedding').trim(),
        gender: 'Men',
        colors: ['Ivory', 'Champagne Gold'],
        fabric: String(fabric || 'Handwoven Silk & Zardozi').trim(),
        price: parsedPrice,
        description: String(description || 'Bespoke occasion ensemble from the Vastra Atelier.').trim(),
        image: (image && String(image).trim()) || '/catalog-images/vas-wed-001.jpg',
        sizes: ['Made-to-Measure', 'Custom Fit', '38', '40', '42', '44'],
        published: Boolean(published),
        inStock: Boolean(inStock),
        currency: 'INR',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

  list.unshift(created);
  writeJsonFile(targetFile, list);

  appendAuditLog({
    eventType: 'INVENTORY_CREATED',
    outcome: 'SUCCESS',
    actorEmail: req.admin.email,
    target: `${collectionType.toUpperCase()} · ${created.code}`,
    detail: `Added "${created.name}" (${created.category})`,
    ip: getClientIp(req)
  });

  res.status(201).json({ success: true, item: { ...created, collectionType } });
});

// Admin Update Inventory Item (Festive or Catalog)
app.put('/api/admin/inventory/:collection/:id', requireAdminAuth, (req, res) => {
  const { collection, id } = req.params;
  if (!['festive', 'catalog'].includes(collection)) {
    return res.status(400).json({ success: false, error: 'Invalid collection.' });
  }

  const updates = req.body || {};
  if (updates.image !== undefined && !isSafeImageUrl(updates.image)) {
    return res.status(400).json({ success: false, error: 'Image URL must be a valid relative path or http(s) URL.' });
  }

  const targetFile = collection === 'festive' ? FESTIVE_FILE : PRODUCTS_FILE;
  const list = readJsonFile(targetFile, []);
  const index = list.findIndex(p => p.id === id || p.code?.toLowerCase() === id.toLowerCase());

  if (index === -1) {
    return res.status(404).json({ success: false, error: 'Ensemble not found.' });
  }

  const existing = list[index];
  const next = { ...existing };

  if (typeof updates.code === 'string' && updates.code.trim()) next.code = updates.code.trim().toUpperCase();
  if (typeof updates.name === 'string' && updates.name.trim()) next.name = updates.name.trim();
  if (typeof updates.category === 'string' && updates.category.trim()) next.category = updates.category.trim();
  if (typeof updates.occasion === 'string' && updates.occasion.trim()) next.occasion = updates.occasion.trim();
  if (typeof updates.fabric === 'string') next.fabric = updates.fabric.trim();
  if (typeof updates.description === 'string') next.description = updates.description.trim();
  if (typeof updates.badge === 'string') next.badge = updates.badge.trim();
  if (typeof updates.image === 'string' && updates.image.trim()) next.image = updates.image.trim();

  if (updates.price !== undefined && updates.price !== '') {
    next.price = collection === 'festive'
      ? (Number(updates.price) || existing.price)
      : (isNaN(Number(updates.price)) ? String(updates.price).trim() : Number(updates.price));
  }
  if (updates.mrp !== undefined && updates.mrp !== '') {
    next.mrp = Number(updates.mrp) || existing.mrp;
  }
  if (updates.stock !== undefined && updates.stock !== '') {
    const parsedStock = Math.max(0, Number(updates.stock) || 0);
    next.stock = parsedStock;
    next.inStock = parsedStock > 0;
  }
  if (typeof updates.inStock === 'boolean') next.inStock = updates.inStock;
  if (typeof updates.published === 'boolean') next.published = updates.published;
  next.updatedAt = new Date().toISOString();

  list[index] = next;
  writeJsonFile(targetFile, list);

  appendAuditLog({
    eventType: 'INVENTORY_UPDATED',
    outcome: 'SUCCESS',
    actorEmail: req.admin.email,
    target: `${collection.toUpperCase()} · ${next.code}`,
    detail: `Updated "${next.name}" (Price: ${next.price}, Available: ${next.inStock !== false && next.published !== false ? 'Yes' : 'No'})`,
    ip: getClientIp(req)
  });

  res.json({ success: true, item: { ...next, collectionType: collection } });
});

// Admin 1-click Availability / Stock Status Toggle
app.patch('/api/admin/inventory/:collection/:id/availability', requireAdminAuth, (req, res) => {
  const { collection, id } = req.params;
  if (!['festive', 'catalog'].includes(collection)) {
    return res.status(400).json({ success: false, error: 'Invalid collection.' });
  }

  const targetFile = collection === 'festive' ? FESTIVE_FILE : PRODUCTS_FILE;
  const list = readJsonFile(targetFile, []);
  const index = list.findIndex(p => p.id === id || p.code?.toLowerCase() === id.toLowerCase());

  if (index === -1) {
    return res.status(404).json({ success: false, error: 'Ensemble not found.' });
  }

  const item = list[index];
  const currentlyAvailable = item.published !== false && item.inStock !== false && (typeof item.stock !== 'number' || item.stock > 0);
  const nextAvailable = typeof req.body?.available === 'boolean' ? req.body.available : !currentlyAvailable;

  item.published = nextAvailable;
  item.inStock = nextAvailable;
  if (collection === 'festive') {
    item.stock = nextAvailable ? (item.stock > 0 ? item.stock : 10) : 0;
  }
  item.updatedAt = new Date().toISOString();

  list[index] = item;
  writeJsonFile(targetFile, list);

  appendAuditLog({
    eventType: 'INVENTORY_TOGGLED',
    outcome: 'SUCCESS',
    actorEmail: req.admin.email,
    target: `${collection.toUpperCase()} · ${item.code}`,
    detail: `Availability set to ${nextAvailable ? 'In Stock / Published' : 'Out of Stock / Hidden'}`,
    ip: getClientIp(req)
  });

  res.json({ success: true, item: { ...item, collectionType: collection } });
});

// Admin Security Audit Log
app.get('/api/admin/audit-log', requireAdminAuth, (req, res) => {
  const logs = readJsonFile(ADMIN_AUDIT_FILE, []);
  res.json({ success: true, count: logs.length, logs });
});

// 6. Admin: Get all inquiries (Protected)
app.get('/api/admin/inquiries', requireAdminAuth, (req, res) => {
  const inquiries = readJsonFile(INQUIRIES_FILE, []);
  res.json({ success: true, count: inquiries.length, inquiries });
});

// 7. Admin: Update inquiry status (Protected)
app.patch('/api/admin/inquiries/:id', requireAdminAuth, (req, res) => {
  const { id } = req.params;
  const { status } = req.body || {};
  const inquiries = readJsonFile(INQUIRIES_FILE, []);
  const inq = inquiries.find(i => i.id === id);

  if (!inq) {
    return res.status(404).json({ success: false, error: 'Inquiry not found' });
  }

  if (status && !VALID_INQUIRY_STATUSES.includes(status)) {
    return res.status(400).json({ success: false, error: 'Invalid inquiry status' });
  }

  if (status) inq.status = status;
  writeJsonFile(INQUIRIES_FILE, inquiries);

  appendAuditLog({
    eventType: 'INQUIRY_UPDATED',
    outcome: 'SUCCESS',
    actorEmail: req.admin.email,
    target: inq.id,
    detail: `Inquiry for ${inq.customerName} set to ${inq.status}`,
    ip: getClientIp(req)
  });

  res.json({ success: true, inquiry: inq });
});

// 8. Admin: Update product details (Protected)
app.put('/api/admin/products/:id', requireAdminAuth, (req, res) => {
  const { id } = req.params;
  const updates = req.body || {};
  if (updates.image !== undefined && !isSafeImageUrl(updates.image)) {
    return res.status(400).json({ success: false, error: 'Invalid image URL' });
  }

  const products = readJsonFile(PRODUCTS_FILE, []);
  const index = products.findIndex(p => p.id === id || p.code === id);

  if (index === -1) {
    return res.status(404).json({ success: false, error: 'Product not found' });
  }

  products[index] = {
    ...products[index],
    ...updates,
    updatedAt: new Date().toISOString()
  };

  writeJsonFile(PRODUCTS_FILE, products);
  res.json({ success: true, product: products[index] });
});

// 9. Admin: Add product (Protected)
app.post('/api/admin/products', requireAdminAuth, (req, res) => {
  const newProduct = req.body || {};
  if (!newProduct.name || !newProduct.code) {
    return res.status(400).json({ success: false, error: 'Product name and code are required' });
  }
  if (newProduct.image !== undefined && !isSafeImageUrl(newProduct.image)) {
    return res.status(400).json({ success: false, error: 'Invalid image URL' });
  }

  const products = readJsonFile(PRODUCTS_FILE, []);
  const id = newProduct.id || newProduct.code.toLowerCase().replace(/[^a-z0-9]/g, '-');

  const created = {
    ...newProduct,
    id,
    published: newProduct.published ?? true,
    createdAt: new Date().toISOString()
  };

  products.push(created);
  writeJsonFile(PRODUCTS_FILE, products);

  res.status(201).json({ success: true, product: created });
});

// ================= PAGE ROUTES =================

// Dedicated Clothing Catalog Page
app.get('/clothing-catalog', (req, res) => {
  res.sendFile(path.join(__dirname, 'clothing-catalog.html'));
});

app.get('/clothing-catalog/*', (req, res) => {
  res.sendFile(path.join(__dirname, 'clothing-catalog.html'));
});

// Dedicated Patron Profile Dashboard Page
app.get('/profile', (req, res) => {
  res.sendFile(path.join(__dirname, 'profile.html'));
});

app.get('/profile/*', (req, res) => {
  res.sendFile(path.join(__dirname, 'profile.html'));
});

app.get('/profile.html', (req, res) => {
  res.sendFile(path.join(__dirname, 'profile.html'));
});

app.get('/public/profile.html', (req, res) => {
  res.redirect(301, '/profile');
});

// Restricted Chief Curator Atelier Admin Page
app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'admin.html'));
});

app.get('/admin/*', (req, res) => {
  res.sendFile(path.join(__dirname, 'admin.html'));
});

app.get('/admin.html', (req, res) => {
  res.sendFile(path.join(__dirname, 'admin.html'));
});

// Home Page Fallback
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`Vastra Atelier & Showroom running on http://0.0.0.0:${PORT}`);
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Please wait or stop the existing process.`);
  } else {
    console.error('Server error:', err);
  }
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('Unhandled Rejection at:', promise, 'reason:', reason);
});
