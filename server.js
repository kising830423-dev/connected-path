import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import express from 'express';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

try { require('dotenv').config({ path: '.env.local', override: false }); } catch (_) {}

const app = express();
app.use(express.json());

// ─── Apple Pay 域名验证文件（必须 application/octet-stream）────
app.get('/.well-known/apple-developer-merchantid-domain-association', (req, res) => {
  const file = path.join(__dirname, '.well-known', 'apple-developer-merchantid-domain-association');
  if (require('fs').existsSync(file)) {
    res.setHeader('Content-Type', 'application/octet-stream');
    res.sendFile(file);
  } else {
    res.status(404).send('Domain association file not found');
  }
});

app.use(express.static(path.join(__dirname)));

// ─── PayPal Config ────────────────────────────────────────────
const BASE = 'https://api.sandbox.paypal.com';
const CLIENT_ID = process.env.PAYPAL_CLIENT_ID;
const CLIENT_SECRET = process.env.PAYPAL_CLIENT_SECRET;
const PARTNER_ID = process.env.PAYPAL_PARTNER_ID || '';
const MERCHANT_ID = process.env.PAYPAL_MERCHANT_ID || '';
const BN_CODE = process.env.PAYPAL_BN_CODE || '';
const DOMAINS = process.env.DOMAINS || 'example.com';
const PORT = process.env.PORT || 3003;

// ─── Access Token（平台 Token，有缓存）────────────────────────
let _token = null, _expiry = 0;

async function getToken() {
  if (_token && Date.now() < _expiry - 60_000) return _token;
  const creds = Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64');
  const r = await fetch(`${BASE}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${creds}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  const data = await r.json();
  _token = data.access_token;
  _expiry = Date.now() + data.expires_in * 1000;
  console.log('[Token] refreshed');
  return _token;
}

// ─── Auth-Assertion（平台代经销商操作）────────────────────────
function getAuthAssertion(merchantId) {
  const header = Buffer.from('{"alg":"none"}').toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    iss: CLIENT_ID,
    payer_id: merchantId,
  })).toString('base64url');
  return `${header}.${payload}.`;
}

function partnerHeaders(merchantId) {
  const h = {};
  if (merchantId) h['PayPal-Auth-Assertion'] = getAuthAssertion(merchantId);
  if (BN_CODE) h['PayPal-Partner-Attribution-Id'] = BN_CODE;
  return h;
}

// ─── Dealers DB（JSON 文件）───────────────────────────────────
const DEALERS_FILE = path.join(__dirname, 'dealers.json');

function loadDealers() {
  try { return JSON.parse(fs.readFileSync(DEALERS_FILE, 'utf8')); }
  catch { return { dealers: [] }; }
}

function saveDealers(data) {
  fs.writeFileSync(DEALERS_FILE, JSON.stringify(data, null, 2));
}

function findDealer(merchantId) {
  return loadDealers().dealers.find(d => d.merchantId === merchantId);
}

// ─── 查询经销商入驻信息（Merchant Integrations API）──────────
async function queryDealerInfo(merchantId) {
  if (!PARTNER_ID) return null;
  const token = await getToken();
  const r = await fetch(
    `${BASE}/v1/customer/partners/${PARTNER_ID}/merchant-integrations/${merchantId}`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!r.ok) return null;
  return r.json();
}

async function queryDealerByTracking(trackingId) {
  if (!PARTNER_ID) return null;
  const token = await getToken();
  const r = await fetch(
    `${BASE}/v1/customer/partners/${PARTNER_ID}/merchant-integrations?tracking_id=${trackingId}`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!r.ok) return null;
  return r.json();
}

// ─── 同步 pending 经销商的 merchantId ────────────────────────
async function syncPendingDealers() {
  const db = loadDealers();
  let changed = false;

  for (const d of db.dealers) {
    if (d.merchantId || !d.trackingId) continue;
    try {
      const result = await queryDealerByTracking(d.trackingId);
      if (result?.merchant_id) {
        const dup = db.dealers.find(x => x.merchantId === result.merchant_id && x !== d);
        if (dup) { d._remove = true; }
        else {
          d.merchantId = result.merchant_id;
          d.status = 'active';
          try {
            const info = await queryDealerInfo(result.merchant_id);
            if (info?.legal_name) d.name = info.legal_name;
            if (info?.primary_email) d.email = info.primary_email;
          } catch (_) {}
        }
        changed = true;
        console.log(`[Sync] ${d.trackingId} → ${result.merchant_id}`);
      }
    } catch (err) {
      console.error(`[Sync Error] ${d.trackingId}:`, err.message);
    }
  }
  if (changed) {
    db.dealers = db.dealers.filter(d => !d._remove);
    saveDealers(db);
  }
  return db.dealers;
}

// ─── GET /api/dealers — 列出所有经销商 ───────────────────────
app.get('/api/dealers', async (req, res) => {
  const db = loadDealers();
  const hasPending = db.dealers.some(d => !d.merchantId && d.trackingId);
  if (hasPending) {
    const dealers = await syncPendingDealers();
    return res.json(dealers);
  }
  res.json(db.dealers);
});

// ─── GET /api/dealers/:id — 获取单个经销商 ───────────────────
app.get('/api/dealers/:id', (req, res) => {
  const dealer = findDealer(req.params.id);
  if (!dealer) return res.status(404).json({ error: 'Dealer not found' });
  res.json(dealer);
});

// ─── GET /api/client-id — V5 SDK 加载用 ──────────────────────
app.get('/api/client-id', (req, res) => {
  res.json({ clientId: CLIENT_ID, merchantId: MERCHANT_ID, bnCode: BN_CODE });
});

// ─── POST /api/apple-pay/register-domain — 注册 Apple Pay 域名 ─
app.post('/api/apple-pay/register-domain', async (req, res) => {
  const { domain, dealerMerchantId } = req.body;
  if (!domain) return res.status(400).json({ error: 'domain is required' });
  if (!dealerMerchantId) return res.status(400).json({ error: 'dealerMerchantId is required' });
  try {
    const token = await getToken();
    // 域名注册需要用经销商的 Merchant ID（不是平台），用 Auth Assertion 代经销商操作
    const assertion = getAuthAssertion(dealerMerchantId);
    const r = await fetch(`${BASE}/v1/customer/wallet-domains`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'PayPal-Auth-Assertion': assertion,
      },
      body: JSON.stringify({ provider_type: 'APPLE_PAY', domain: { name: domain } }),
    });
    const data = await r.json();
    console.log('[Apple Pay Register]', domain, r.status, JSON.stringify(data));
    res.status(r.status).json(data);
  } catch (err) {
    console.error('[Apple Pay Register]', err);
    res.status(500).json({ error: err.message });
  }
});

// ─── GET /api/client-token — Apple Pay / Google Pay 需要 ─────
app.get('/api/client-token', async (req, res) => {
  try {
    const creds = Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64');
    const params = new URLSearchParams();
    params.append('grant_type', 'client_credentials');
    params.append('response_type', 'client_token');
    params.append('intent', 'sdk_init');
    params.append('domains[]', DOMAINS);
    const r = await fetch(`${BASE}/v1/oauth2/token`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${creds}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params,
    });
    const data = await r.json();
    res.json({ clientToken: data.access_token });
  } catch (err) {
    console.error('[Client Token]', err);
    res.status(500).json({ error: err.message });
  }
});

// ─── POST /api/dealers/onboard — 创建 PPCP referral ──────────
app.post('/api/dealers/onboard', async (req, res) => {
  const { name } = req.body;
  if (!name) return res.status(400).json({ error: 'name is required' });

  try {
    const token = await getToken();
    const trackingId = `dealer_${crypto.randomBytes(6).toString('hex')}`;
    const inviteToken = crypto.randomBytes(12).toString('hex');
    const host = `${req.protocol}://${req.get('host')}`;

    const body = {
      tracking_id: trackingId,
      preferred_language_code: 'en-AU',
      operations: [{
        operation: 'API_INTEGRATION',
        api_integration_preference: {
          rest_api_integration: {
            integration_method: 'PAYPAL',
            integration_type: 'THIRD_PARTY',
            third_party_details: {
              features: ['PAYMENT', 'REFUND', 'ACCESS_MERCHANT_INFORMATION'],
            },
          },
        },
      }],
      products: ['PPCP', 'PAYMENT_METHODS'],
      capabilities: ['APPLE_PAY', 'GOOGLE_PAY'],
      legal_consents: [{ type: 'SHARE_DATA_CONSENT', granted: true }],
      partner_config_override: {
        return_url: `${host}/onboard/return`,
      },
    };

    const r = await fetch(`${BASE}/v2/customer/partner-referrals`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    const result = await r.json();
    if (!r.ok) {
      console.error('[Onboard Error]', JSON.stringify(result, null, 2));
      return res.status(r.status).json({ error: result });
    }

    const actionUrl = result.links?.find(l => l.rel === 'action_url')?.href;
    if (!actionUrl) return res.status(500).json({ error: 'No action_url returned' });

    // 保存 pending 记录
    const db = loadDealers();
    db.dealers.push({
      trackingId,
      inviteToken,
      merchantId: null,
      name,
      status: 'pending',
      onboardedAt: new Date().toISOString(),
    });
    saveDealers(db);

    const inviteLink = `${host}/onboard?token=${inviteToken}`;
    console.log(`[Onboard] ${name} trackingId=${trackingId}`);
    res.json({ actionUrl, inviteLink, trackingId });
  } catch (err) {
    console.error('[Onboard]', err);
    res.status(500).json({ error: err.message });
  }
});

// ─── POST /api/dealers/reauthorize — 对 pending 经销商重新发起授权 ──
app.post('/api/dealers/reauthorize', async (req, res) => {
  const { trackingId } = req.body;
  if (!trackingId) return res.status(400).json({ error: 'trackingId is required' });

  const db = loadDealers();
  const dealer = db.dealers.find(d => d.trackingId === trackingId);
  if (!dealer) return res.status(404).json({ error: 'Dealer not found' });

  try {
    const token = await getToken();
    const host = `${req.protocol}://${req.get('host')}`;
    const body = {
      tracking_id: trackingId,
      preferred_language_code: 'en-AU',
      operations: [{
        operation: 'API_INTEGRATION',
        api_integration_preference: {
          rest_api_integration: {
            integration_method: 'PAYPAL',
            integration_type: 'THIRD_PARTY',
            third_party_details: {
              features: ['PAYMENT', 'REFUND', 'ACCESS_MERCHANT_INFORMATION'],
            },
          },
        },
      }],
      products: ['PPCP', 'PAYMENT_METHODS'],
      capabilities: ['APPLE_PAY', 'GOOGLE_PAY'],
      legal_consents: [{ type: 'SHARE_DATA_CONSENT', granted: true }],
      partner_config_override: { return_url: `${host}/onboard/return` },
    };

    const r = await fetch(`${BASE}/v2/customer/partner-referrals`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const result = await r.json();
    if (!r.ok) return res.status(r.status).json({ error: result });

    const actionUrl = result.links?.find(l => l.rel === 'action_url')?.href;
    if (!actionUrl) return res.status(500).json({ error: 'No action_url returned' });

    console.log(`[Reauthorize] ${dealer.name} trackingId=${trackingId}`);
    res.json({ actionUrl });
  } catch (err) {
    console.error('[Reauthorize]', err);
    res.status(500).json({ error: err.message });
  }
});

// ─── GET /onboard?token=xxx — 经销商点击邀请链接 ─────────────
app.get('/onboard', async (req, res) => {
  const { token } = req.query;
  const db = loadDealers();
  const dealer = db.dealers.find(d => d.inviteToken === token);
  if (!dealer) return res.status(404).send('Invalid or expired invite link.');

  try {
    const platformToken = await getToken();
    const host = `${req.protocol}://${req.get('host')}`;
    const body = {
      tracking_id: dealer.trackingId,
      preferred_language_code: 'en-AU',
      operations: [{
        operation: 'API_INTEGRATION',
        api_integration_preference: {
          rest_api_integration: {
            integration_method: 'PAYPAL',
            integration_type: 'THIRD_PARTY',
            third_party_details: {
              features: ['PAYMENT', 'REFUND', 'ACCESS_MERCHANT_INFORMATION'],
            },
          },
        },
      }],
      products: ['PPCP', 'PAYMENT_METHODS'],
      capabilities: ['APPLE_PAY', 'GOOGLE_PAY'],
      legal_consents: [{ type: 'SHARE_DATA_CONSENT', granted: true }],
      partner_config_override: { return_url: `${host}/onboard/return` },
    };
    const r = await fetch(`${BASE}/v2/customer/partner-referrals`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${platformToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const result = await r.json();
    const actionUrl = result.links?.find(l => l.rel === 'action_url')?.href;
    if (actionUrl) return res.redirect(actionUrl);
  } catch (err) {
    console.error('[Onboard Invite]', err);
  }
  res.status(500).send('Failed to generate onboarding link. Please try again.');
});

// ─── GET /onboard/return — PayPal 回调 ───────────────────────
app.get('/onboard/return', async (req, res) => {
  const {
    merchantId: trackingId,
    merchantIdInPayPal,
    permissionsGranted,
  } = req.query;

  if (!merchantIdInPayPal) return res.status(400).send('Missing merchantIdInPayPal');

  const db = loadDealers();
  const pending = db.dealers.find(d => d.trackingId === trackingId && !d.merchantId);
  const existing = db.dealers.find(d => d.merchantId === merchantIdInPayPal);

  if (existing) {
    existing.status = permissionsGranted === 'true' ? 'active' : 'pending';
  } else if (pending) {
    pending.merchantId = merchantIdInPayPal;
    pending.status = permissionsGranted === 'true' ? 'active' : 'pending';
    pending.permissionsGranted = permissionsGranted === 'true';
  } else {
    db.dealers.push({
      trackingId: trackingId || '',
      merchantId: merchantIdInPayPal,
      name: '',
      status: permissionsGranted === 'true' ? 'active' : 'pending',
      permissionsGranted: permissionsGranted === 'true',
      onboardedAt: new Date().toISOString(),
    });
  }

  let dealerName = pending?.name || existing?.name || '';
  try {
    const info = await queryDealerInfo(merchantIdInPayPal);
    if (info?.legal_name) {
      dealerName = info.legal_name;
      const target = pending || existing || db.dealers.find(d => d.merchantId === merchantIdInPayPal);
      if (target) {
        target.name = info.legal_name;
        if (info.primary_email) target.email = info.primary_email;
      }
    }
  } catch (_) {}

  saveDealers(db);
  console.log(`[Onboard Complete] ${merchantIdInPayPal} name: ${dealerName}`);

  const host = `${req.protocol}://${req.get('host')}`;
  const checkoutUrl = `${host}/checkout.html?id=${merchantIdInPayPal}`;

  res.redirect(`/onboard-return.html?merchantId=${merchantIdInPayPal}&name=${encodeURIComponent(dealerName)}&checkoutUrl=${encodeURIComponent(checkoutUrl)}&status=${permissionsGranted}`);
});

// ─── POST /api/orders/create — 代经销商创建订单 ──────────────
app.post('/api/orders/create', async (req, res) => {
  const { merchantId, amount, description = '' } = req.body;
  if (!merchantId) return res.status(400).json({ error: 'merchantId is required' });
  if (!amount || isNaN(amount) || Number(amount) <= 0) {
    return res.status(400).json({ error: 'Invalid amount' });
  }

  try {
    const token = await getToken();
    const orderBody = {
      intent: 'CAPTURE',
      purchase_units: [{
        amount: { currency_code: 'AUD', value: Number(amount).toFixed(2) },
        payee: { merchant_id: merchantId },
        ...(description ? { description } : {}),
      }],
    };

    const r = await fetch(`${BASE}/v2/checkout/orders`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...partnerHeaders(merchantId),
      },
      body: JSON.stringify(orderBody),
    });

    const order = await r.json();
    if (!r.ok) {
      console.error('[Create Order Error]', JSON.stringify(order, null, 2));
      return res.status(r.status).json({ error: order });
    }
    console.log(`[Order Created] ${order.id} AUD ${amount} → dealer ${merchantId}`);
    res.json({ id: order.id });
  } catch (err) {
    console.error('[Create Order]', err);
    res.status(500).json({ error: err.message });
  }
});

// ─── POST /api/orders/capture — 代经销商 capture ─────────────
app.post('/api/orders/capture', async (req, res) => {
  const { orderID, merchantId } = req.body;
  if (!orderID || !merchantId) {
    return res.status(400).json({ error: 'orderID and merchantId are required' });
  }

  try {
    const token = await getToken();
    const r = await fetch(`${BASE}/v2/checkout/orders/${orderID}/capture`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...partnerHeaders(merchantId),
      },
    });
    const data = await r.json();
    if (!r.ok) {
      console.error('[Capture Error]', JSON.stringify(data, null, 2));
      return res.status(r.status).json({ error: data });
    }
    const capture = data?.purchase_units?.[0]?.payments?.captures?.[0];
    console.log(`[Capture] ${orderID} → ${capture?.status} ${capture?.id}`);
    res.json(data);
  } catch (err) {
    console.error('[Capture]', err);
    res.status(500).json({ error: err.message });
  }
});

// ─── 启动 ─────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`Connected Path server — http://localhost:${PORT}`);
  console.log(`Platform Client ID: ${CLIENT_ID?.slice(0, 12)}...`);
});
