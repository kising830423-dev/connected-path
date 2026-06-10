# Connected Path — 车企平台 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 构建车企平台（Platform）+ 经销商（Sub Seller）PayPal 支付 Demo，包含 PPCP Onboard、PayPal Buttons、ACDC、Apple Pay、Google Pay，澳洲市场 AUD。

**Architecture:** 单服务器 monorepo（Node.js + Express），前端 V5 SDK，后端 Orders v2 + Partner Referrals API。平台用 PayPal-Auth-Assertion 代经销商操作，经销商 PPCP Onboard 开通 ACDC + Apple Pay + Google Pay 能力。数据持久化到 dealers.json。

**Tech Stack:** Node.js, Express, PayPal JS SDK v5, PayPal Orders v2 API, PayPal Partner Referrals v2 API, HTML/CSS/JS（无框架）

---

## File Map

| Action | File | Responsibility |
|--------|------|----------------|
| Create | `demo/connected-path/package.json` | 项目依赖（express + dotenv） |
| Create | `demo/connected-path/.env.local` | 环境变量（平台凭证，端口 3003） |
| Create | `demo/connected-path/dealers.json` | 经销商数据库（初始空数组） |
| Create | `demo/connected-path/server.js` | 全部后端逻辑（API + 静态文件） |
| Create | `demo/connected-path/index.html` | 车企管理后台（经销商列表 + 入驻） |
| Create | `demo/connected-path/checkout.html` | 买家结账页（V5 SDK，AUD，4种支付） |
| Create | `demo/connected-path/onboard-return.html` | Onboard 完成回跳页 |

---

## Chunk 1: 项目脚手架

### Task 1: 初始化项目文件

**Files:**
- Create: `demo/connected-path/package.json`
- Create: `demo/connected-path/.env.local`
- Create: `demo/connected-path/dealers.json`

- [ ] **Step 1: 创建项目目录**

```bash
mkdir -p /Users/haolu/Desktop/payment_local/demo/connected-path
cd /Users/haolu/Desktop/payment_local/demo/connected-path
```

- [ ] **Step 2: 创建 package.json**

```json
{
  "name": "connected-path",
  "version": "1.0.0",
  "description": "PayPal Connected Path — 车企平台 + 经销商支付 Demo",
  "main": "server.js",
  "scripts": {
    "start": "node server.js"
  },
  "dependencies": {
    "dotenv": "^16.3.1",
    "express": "^4.18.2"
  }
}
```

- [ ] **Step 3: 创建 .env.local**

```bash
PAYPAL_ENV=sandbox
PAYPAL_CLIENT_ID=AR3GUyFNee1mpko399c0nDYbWd5DAcrvnrk187NGzZ5D1Pw_Rr8dTuxW2RWXJPAeI9tObo2gQcSBSfaI
PAYPAL_CLIENT_SECRET=EJWSpbX4r5CrqQw3_qIrMwDE_ECRJbp7FdqazV_NGTlwVC5xwIf677erZdROcDKRYMLz14uCCTZbpzTb
PAYPAL_PARTNER_ID=
PAYPAL_BN_CODE=
PORT=3003
```

> ⚠️ `PAYPAL_PARTNER_ID` 填平台账号的 PayPal Merchant ID（在 PayPal Developer Dashboard 可查）

- [ ] **Step 4: 创建空 dealers.json**

```json
{
  "dealers": []
}
```

- [ ] **Step 5: 安装依赖**

```bash
cd /Users/haolu/Desktop/payment_local/demo/connected-path
npm install
```

Expected: `node_modules/` 目录生成，无 error。

---

## Chunk 2: 服务端核心

### Task 2: server.js — 基础设施（Token + Auth + DB 操作）

**Files:**
- Create: `demo/connected-path/server.js`

- [ ] **Step 1: 创建 server.js 基础设施部分**

```javascript
require('dotenv').config({ path: '.env.local' });
const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname)));

// ─── PayPal Config ────────────────────────────────────────────
const BASE = 'https://api.sandbox.paypal.com';
const CLIENT_ID = process.env.PAYPAL_CLIENT_ID;
const CLIENT_SECRET = process.env.PAYPAL_CLIENT_SECRET;
const PARTNER_ID = process.env.PAYPAL_PARTNER_ID || '';
const BN_CODE = process.env.PAYPAL_BN_CODE || '';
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
```

- [ ] **Step 2: 验证服务器基础结构可启动**

```bash
cd /Users/haolu/Desktop/payment_local/demo/connected-path
# 先在文件底部追加临时监听代码（正式版 Task 4 完成后会有完整的）
echo "app.listen(PORT, () => console.log('running'));" >> server.js
node server.js
```

Expected 输出：`running` 且无报错。验证后 Ctrl+C 停止，删除临时那行（正式监听在 Task 4）。

```bash
# 删除临时监听行
head -n -1 server.js > server_tmp.js && mv server_tmp.js server.js
```

---

### Task 3: server.js — Onboard API

**Files:**
- Modify: `demo/connected-path/server.js` （追加）

- [ ] **Step 1: 追加 syncPendingDealers + Onboard API**

将以下代码追加到 server.js（接着 Task 2 内容之后）：

```javascript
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
  res.json({ clientId: CLIENT_ID, bnCode: BN_CODE });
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

// ─── GET /onboard?token=xxx — 经销商点击邀请链接 ─────────────
app.get('/onboard', async (req, res) => {
  const { token } = req.query;
  const db = loadDealers();
  const dealer = db.dealers.find(d => d.inviteToken === token);
  if (!dealer) return res.status(404).send('Invalid or expired invite link.');

  // 重新生成 action_url（referral 有时效，需要重新获取）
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

  // 从 PayPal 拉取经销商名称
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
```

---

### Task 4: server.js — 订单 API + 启动

**Files:**
- Modify: `demo/connected-path/server.js` （追加）

- [ ] **Step 1: 追加 create-order + capture + 服务器启动**

```javascript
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
```

- [ ] **Step 2: 验证服务器完整启动**

```bash
cd /Users/haolu/Desktop/payment_local/demo/connected-path
node server.js
```

Expected 输出：
```
Connected Path server — http://localhost:3003
Platform Client ID: AR3GUyFNee...
```

- [ ] **Step 3: 测试 API 端点**

```bash
# 1. 测 client-id
curl http://localhost:3003/api/client-id
# Expected: {"clientId":"AR3GUyFN...","bnCode":""}

# 2. 测 dealers 列表（空）
curl http://localhost:3003/api/dealers
# Expected: []

# 3. 测 onboard（需要 PAYPAL_PARTNER_ID 已填）
curl -X POST http://localhost:3003/api/dealers/onboard \
  -H "Content-Type: application/json" \
  -d '{"name":"Test Dealer"}'
# Expected: {"actionUrl":"https://...","inviteLink":"http://localhost:3003/onboard?token=..."}
```

---

## Chunk 3: 前端页面

### Task 5: index.html — 管理后台

**Files:**
- Create: `demo/connected-path/index.html`

- [ ] **Step 1: 创建管理后台 index.html**

```html
<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Connected Path — 经销商管理平台</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #f0f2f5; color: #1a1a1a; min-height: 100vh; }
    .header { background: linear-gradient(135deg, #003087 0%, #0070ba 100%); color: #fff; padding: 40px 20px; text-align: center; }
    .header h1 { font-size: 28px; margin-bottom: 6px; }
    .header p { font-size: 14px; opacity: .8; margin-bottom: 24px; }
    .btn { display: inline-block; padding: 12px 28px; border: none; border-radius: 8px; font-size: 15px; font-weight: 600; cursor: pointer; transition: all .2s; }
    .btn-primary { background: #ffc439; color: #111; }
    .btn-primary:hover { background: #f0b429; transform: translateY(-1px); }
    .container { max-width: 680px; margin: 0 auto; padding: 32px 16px; }
    .section-title { font-size: 16px; color: #555; margin-bottom: 16px; font-weight: 600; }
    .dealer-list { list-style: none; }
    .dealer-item { background: #fff; border-radius: 12px; padding: 20px; box-shadow: 0 2px 8px rgba(0,0,0,.06); margin-bottom: 12px; display: flex; justify-content: space-between; align-items: center; }
    .dealer-info h3 { font-size: 16px; margin-bottom: 4px; }
    .dealer-info p { font-size: 13px; color: #888; font-family: monospace; }
    .status { font-size: 12px; padding: 4px 10px; border-radius: 12px; font-weight: 600; }
    .status-active { background: #d4edda; color: #155724; }
    .status-pending { background: #fff3cd; color: #856404; }
    .dealer-actions { display: flex; gap: 8px; align-items: center; }
    .btn-sm { padding: 8px 16px; font-size: 13px; background: #0070ba; color: #fff; border: none; border-radius: 8px; cursor: pointer; text-decoration: none; }
    .btn-sm:hover { background: #005ea6; }
    .btn-sm-outline { background: transparent; color: #0070ba; border: 1px solid #0070ba; }
    .btn-sm-outline:hover { background: #f0f7ff; }
    .empty-state { text-align: center; padding: 48px 20px; color: #aaa; }
    .empty-state p { font-size: 14px; margin-top: 8px; }
    /* Modal */
    .modal-overlay { display: none; position: fixed; inset: 0; background: rgba(0,0,0,.5); z-index: 100; justify-content: center; align-items: center; }
    .modal-overlay.active { display: flex; }
    .modal { background: #fff; border-radius: 16px; padding: 32px; max-width: 480px; width: 90%; }
    .modal h3 { font-size: 20px; margin-bottom: 20px; color: #003087; }
    .modal label { display: block; font-size: 13px; color: #666; margin-bottom: 4px; margin-top: 16px; }
    .modal input { width: 100%; padding: 12px; border: 1px solid #ddd; border-radius: 8px; font-size: 15px; outline: none; }
    .modal input:focus { border-color: #0070ba; }
    .modal .btn-submit { width: 100%; padding: 14px; background: #0070ba; color: #fff; border: none; border-radius: 8px; font-size: 16px; font-weight: 600; cursor: pointer; margin-top: 20px; }
    .modal .btn-submit:hover { background: #005ea6; }
    .modal .btn-submit:disabled { background: #ccc; cursor: not-allowed; }
    .modal .btn-cancel { width: 100%; padding: 12px; background: #eee; color: #666; border: none; border-radius: 8px; font-size: 14px; cursor: pointer; margin-top: 8px; }
    .modal .btn-cancel:hover { background: #ddd; }
    .invite-box { background: #f0f7ff; border: 1px solid #c5d5ff; border-radius: 8px; padding: 14px; margin-top: 16px; word-break: break-all; font-size: 13px; color: #003087; display: none; }
    .invite-box .invite-label { font-size: 12px; color: #888; margin-bottom: 6px; font-weight: 600; }
    .btn-copy { background: #0070ba; color: #fff; border: none; padding: 6px 14px; border-radius: 6px; font-size: 12px; cursor: pointer; margin-top: 8px; }
    .error-msg { background: #fff3f3; border: 1px solid #fcc; color: #c00; padding: 10px; border-radius: 8px; font-size: 13px; margin-top: 12px; display: none; }
  </style>
</head>
<body>
  <div class="header">
    <h1>🚗 Connected Path</h1>
    <p>车企平台 — 经销商管理后台 (Powered by PayPal PPCP)</p>
    <button class="btn btn-primary" onclick="showAddModal()">+ 添加经销商</button>
  </div>

  <div class="container">
    <p class="section-title">经销商列表</p>
    <ul class="dealer-list" id="dealer-list">
      <div class="empty-state">
        <p>⏳ 加载中...</p>
      </div>
    </ul>
  </div>

  <!-- Add Dealer Modal -->
  <div class="modal-overlay" id="add-modal">
    <div class="modal">
      <h3>添加经销商</h3>
      <label>经销商名称</label>
      <input type="text" id="dealer-name" placeholder="e.g. Sydney CBD Motors" />
      <div class="invite-box" id="invite-box">
        <div class="invite-label">📎 邀请链接（发送给经销商完成 PayPal 授权）</div>
        <div id="invite-url"></div>
        <button class="btn-copy" onclick="copyInvite()">复制链接</button>
      </div>
      <div class="error-msg" id="error-msg"></div>
      <button class="btn-submit" id="btn-submit" onclick="submitOnboard()">生成邀请链接</button>
      <button class="btn-cancel" onclick="closeAddModal()">关闭</button>
    </div>
  </div>

  <script>
    async function loadDealers() {
      const res = await fetch('/api/dealers');
      const dealers = await res.json();
      const list = document.getElementById('dealer-list');

      if (!dealers.length) {
        list.innerHTML = `<div class="empty-state">
          <p>暂无经销商，点击「添加经销商」开始入驻</p>
        </div>`;
        return;
      }

      list.innerHTML = dealers.map(d => `
        <li class="dealer-item">
          <div class="dealer-info">
            <h3>${d.name || '未命名经销商'}</h3>
            <p>${d.merchantId || '等待完成 PayPal 授权...'}</p>
          </div>
          <div class="dealer-actions">
            <span class="status ${d.status === 'active' ? 'status-active' : 'status-pending'}">
              ${d.status === 'active' ? '✓ 已入驻' : '⏳ 待授权'}
            </span>
            ${d.merchantId ? `<a class="btn-sm" href="/checkout.html?id=${d.merchantId}" target="_blank">收款页</a>` : ''}
          </div>
        </li>
      `).join('');
    }

    function showAddModal() {
      document.getElementById('add-modal').classList.add('active');
      document.getElementById('dealer-name').value = '';
      document.getElementById('invite-box').style.display = 'none';
      document.getElementById('error-msg').style.display = 'none';
      document.getElementById('btn-submit').disabled = false;
      document.getElementById('btn-submit').textContent = '生成邀请链接';
    }

    function closeAddModal() {
      document.getElementById('add-modal').classList.remove('active');
      loadDealers();
    }

    async function submitOnboard() {
      const name = document.getElementById('dealer-name').value.trim();
      if (!name) return alert('请填写经销商名称');

      const btn = document.getElementById('btn-submit');
      btn.disabled = true;
      btn.textContent = '生成中...';
      document.getElementById('error-msg').style.display = 'none';

      try {
        const res = await fetch('/api/dealers/onboard', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(JSON.stringify(data.error));

        document.getElementById('invite-url').textContent = data.inviteLink;
        document.getElementById('invite-box').style.display = 'block';
        btn.textContent = '✓ 链接已生成';
      } catch (err) {
        const errEl = document.getElementById('error-msg');
        errEl.textContent = '生成失败：' + err.message;
        errEl.style.display = 'block';
        btn.disabled = false;
        btn.textContent = '重试';
      }
    }

    function copyInvite() {
      const url = document.getElementById('invite-url').textContent;
      navigator.clipboard.writeText(url).then(() => alert('链接已复制'));
    }

    loadDealers();
    setInterval(loadDealers, 10000); // 每 10 秒刷新（自动检测 pending 转 active）
  </script>
</body>
</html>
```

---

### Task 6: checkout.html — 买家结账页（V5 SDK）

**Files:**
- Create: `demo/connected-path/checkout.html`

- [ ] **Step 1: 创建结账页 checkout.html**

```html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Checkout — Connected Path</title>
  <link rel="stylesheet" href="https://www.paypalobjects.com/webstatic/en_US/developer/docs/css/cardfields.css" />
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #f0f2f5; min-height: 100vh; display: flex; justify-content: center; align-items: flex-start; padding: 40px 16px; }
    .container { max-width: 480px; width: 100%; }
    .brand { text-align: center; margin-bottom: 24px; }
    .brand h1 { font-size: 14px; color: #888; font-weight: 400; margin-bottom: 4px; }
    .brand h2 { font-size: 22px; font-weight: 700; color: #003087; }
    .brand p { font-size: 13px; color: #aaa; margin-top: 4px; }
    .card { background: #fff; border-radius: 16px; padding: 24px; box-shadow: 0 2px 12px rgba(0,0,0,.08); margin-bottom: 16px; }
    .card h3 { font-size: 14px; color: #888; font-weight: 600; margin-bottom: 16px; text-transform: uppercase; letter-spacing: .05em; }
    label { display: block; font-size: 13px; color: #666; margin-bottom: 4px; }
    input[type="number"], input[type="text"] { width: 100%; padding: 14px; border: 1.5px solid #e0e0e0; border-radius: 10px; font-size: 20px; outline: none; transition: border .2s; }
    input[type="number"]:focus, input[type="text"]:focus { border-color: #0070ba; }
    .amount-row { display: flex; gap: 12px; align-items: flex-end; }
    .amount-row .field { flex: 1; }
    .currency-badge { padding: 14px 16px; background: #f5f5f5; border: 1.5px solid #e0e0e0; border-radius: 10px; font-size: 16px; font-weight: 700; color: #003087; width: 72px; text-align: center; }
    .divider { display: flex; align-items: center; gap: 12px; margin: 16px 0; color: #aaa; font-size: 13px; }
    .divider::before, .divider::after { content: ''; flex: 1; height: 1px; background: #eee; }
    .digital-wallets { display: flex; gap: 10px; }
    .digital-wallets > div { flex: 1; }
    #paypal-button-container { margin-bottom: 0; }
    #card-form { margin-top: 4px; }
    #card-name-field-container, #card-number-field-container, #card-expiry-field-container, #card-cvv-field-container { margin-bottom: 12px; height: 50px; }
    .btn-pay-card { width: 100%; padding: 14px; background: #003087; color: #fff; border: none; border-radius: 10px; font-size: 16px; font-weight: 700; cursor: pointer; margin-top: 8px; }
    .btn-pay-card:hover { background: #002070; }
    .btn-pay-card:disabled { background: #ccc; cursor: not-allowed; }
    #result-message { margin-top: 16px; padding: 14px; border-radius: 10px; font-size: 14px; display: none; }
    #result-message.success { background: #d4edda; color: #155724; border: 1px solid #c3e6cb; display: block; }
    #result-message.error { background: #f8d7da; color: #721c24; border: 1px solid #f5c6cb; display: block; }
    .loading { text-align: center; padding: 40px; color: #aaa; }
    #apple-pay-button-container, #google-pay-button-container { min-height: 44px; }
  </style>
</head>
<body>
  <div class="container">
    <div class="brand">
      <h1>🚗 Connected Path</h1>
      <h2 id="dealer-name">Loading...</h2>
      <p>Powered by PayPal</p>
    </div>

    <div class="card">
      <h3>Payment Details</h3>
      <div class="amount-row">
        <div class="field">
          <label>Amount</label>
          <input type="number" id="amount" placeholder="0.00" min="0.01" step="0.01" autofocus />
        </div>
        <div>
          <label>Currency</label>
          <div class="currency-badge">AUD</div>
        </div>
      </div>
      <div style="margin-top: 12px;">
        <label>Description (optional)</label>
        <input type="text" id="description" placeholder="e.g. Vehicle deposit" />
      </div>
    </div>

    <div id="payment-section" style="display:none;">
      <div class="card">
        <h3>Pay with PayPal</h3>
        <div id="paypal-button-container"></div>
      </div>

      <div class="card">
        <h3>Pay with Digital Wallet</h3>
        <div class="digital-wallets">
          <div id="apple-pay-button-container"></div>
          <div id="google-pay-button-container"></div>
        </div>
        <div id="no-wallet-msg" style="display:none; font-size:13px; color:#aaa; text-align:center; padding: 8px 0;">
          Apple Pay / Google Pay not available in this browser
        </div>
      </div>

      <div class="card">
        <h3>Pay with Card</h3>
        <div id="card-name-field-container"></div>
        <div id="card-number-field-container"></div>
        <div style="display:flex; gap:12px;">
          <div id="card-expiry-field-container" style="flex:1;"></div>
          <div id="card-cvv-field-container" style="flex:1;"></div>
        </div>
        <button class="btn-pay-card" id="card-pay-btn" disabled>Pay with Card (AUD)</button>
      </div>
    </div>

    <div id="result-message"></div>
  </div>

  <script>
    const params = new URLSearchParams(window.location.search);
    const merchantId = params.get('id');
    if (!merchantId) {
      document.getElementById('dealer-name').textContent = 'Invalid link';
    }

    let sdkReady = false;
    let cardFields = null;
    let googlePayClient = null;

    // ── 加载经销商信息 + SDK ──────────────────────────────────
    (async () => {
      try {
        // 1. 获取经销商信息
        const dealerRes = await fetch(`/api/dealers/${merchantId}`);
        if (!dealerRes.ok) throw new Error('Dealer not found');
        const dealer = await dealerRes.json();
        document.getElementById('dealer-name').textContent = dealer.name || merchantId;
        document.title = `${dealer.name} — Checkout`;

        // 2. 获取平台 clientId
        const configRes = await fetch('/api/client-id');
        const { clientId, bnCode } = await configRes.json();

        // 3. 动态注入 V5 SDK（PPCP 模式：平台 clientId + 经销商 merchantId）
        const script = document.createElement('script');
        const sdkComponents = 'buttons,card-fields,applepay,googlepay';
        script.src = [
          'https://www.paypal.com/sdk/js',
          `?client-id=${clientId}`,
          `&merchant-id=${merchantId}`,
          `&components=${sdkComponents}`,
          `&currency=AUD`,
        ].join('');
        if (bnCode) script.setAttribute('data-partner-attribution-id', bnCode);
        script.onload = initPayments;
        script.onerror = () => showResult('Failed to load PayPal SDK. Please refresh.', true);
        document.head.appendChild(script);

        // 绑定金额变化 → 更新 card 按钮文案
        document.getElementById('amount').addEventListener('input', updateCardButton);

      } catch (err) {
        document.getElementById('dealer-name').textContent = 'Error loading dealer';
        showResult(err.message, true);
      }
    })();

    function getAmount() {
      const val = parseFloat(document.getElementById('amount').value || '0');
      return val > 0 ? val.toFixed(2) : null;
    }

    function updateCardButton() {
      const amount = getAmount();
      const btn = document.getElementById('card-pay-btn');
      if (amount && cardFields) {
        btn.disabled = false;
        btn.textContent = `Pay AUD ${amount} with Card`;
      } else {
        btn.disabled = true;
        btn.textContent = `Pay with Card (AUD)`;
      }
    }

    // ── createOrder（共享给 4 种支付方式）────────────────────
    async function createOrder() {
      const amount = getAmount();
      if (!amount) { alert('Please enter a valid amount'); throw new Error('No amount'); }
      const description = document.getElementById('description').value.trim();
      const res = await fetch('/api/orders/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ merchantId, amount, description }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(JSON.stringify(data.error));
      console.log('[Order Created]', data.id);
      return data.id;
    }

    // ── onApprove（共享）─────────────────────────────────────
    async function onApprove(data) {
      try {
        const res = await fetch('/api/orders/capture', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ orderID: data.orderID, merchantId }),
        });
        const order = await res.json();
        if (!res.ok) throw new Error(JSON.stringify(order.error));
        const capture = order?.purchase_units?.[0]?.payments?.captures?.[0];
        showResult(`✓ Payment ${capture?.status}! Capture ID: ${capture?.id}`);
        console.log('Capture result', JSON.stringify(order, null, 2));
      } catch (err) {
        showResult('Capture failed: ' + err.message, true);
      }
    }

    // ── 初始化所有支付方式 ────────────────────────────────────
    function initPayments() {
      sdkReady = true;
      document.getElementById('payment-section').style.display = 'block';
      initPayPalButtons();
      initCardFields();
      initApplePay();
      initGooglePay();
    }

    function initPayPalButtons() {
      paypal.Buttons({
        style: { layout: 'vertical', color: 'gold', shape: 'rect', label: 'pay' },
        createOrder,
        onApprove: (data, actions) => onApprove(data),
        onError: (err) => showResult('PayPal error: ' + err, true),
      }).render('#paypal-button-container');
    }

    function initCardFields() {
      cardFields = paypal.CardFields({
        createOrder,
        onApprove: (data) => onApprove(data),
        onError: (err) => showResult('Card error: ' + err, true),
      });
      if (cardFields.isEligible()) {
        cardFields.NameField().render('#card-name-field-container');
        cardFields.NumberField().render('#card-number-field-container');
        cardFields.ExpiryField().render('#card-expiry-field-container');
        cardFields.CVVField().render('#card-cvv-field-container');
        document.getElementById('card-pay-btn').addEventListener('click', async () => {
          const amount = getAmount();
          if (!amount) return alert('Please enter a valid amount');
          try {
            await cardFields.submit();
          } catch (err) {
            showResult('Card payment failed: ' + err, true);
          }
        });
        updateCardButton();
      } else {
        document.getElementById('card-pay-btn').textContent = 'Card not available';
      }
    }

    async function initApplePay() {
      try {
        const applePaySession = paypal.Applepay();
        const config = await applePaySession.config();
        if (!config.isEligible) return;

        const btn = document.createElement('apple-pay-button');
        btn.setAttribute('buttonstyle', 'black');
        btn.setAttribute('type', 'pay');
        btn.setAttribute('locale', 'en-AU');
        btn.style.cssText = 'width:100%; height:44px; cursor:pointer;';
        btn.addEventListener('click', async () => {
          const amount = getAmount();
          if (!amount) return alert('Please enter an amount first');
          const orderId = await createOrder();
          const request = {
            countryCode: 'AU',
            currencyCode: 'AUD',
            merchantCapabilities: config.merchantCapabilities,
            supportedNetworks: config.supportedNetworks,
            total: { label: 'Connected Path', amount, type: 'final' },
          };
          const session = new ApplePaySession(4, request);
          session.onvalidatemerchant = async (e) => {
            const validated = await applePaySession.validateMerchant({ validationUrl: e.validationURL });
            session.completeMerchantValidation(validated);
          };
          session.onpaymentauthorized = async (e) => {
            try {
              await applePaySession.confirmOrder({
                orderId,
                token: e.payment.token,
                billingContact: e.payment.billingContact,
              });
              session.completePayment(ApplePaySession.STATUS_SUCCESS);
              await onApprove({ orderID: orderId });
            } catch {
              session.completePayment(ApplePaySession.STATUS_FAILURE);
            }
          };
          session.begin();
        });
        document.getElementById('apple-pay-button-container').appendChild(btn);
      } catch (_) {
        checkWalletAvailability();
      }
    }

    async function initGooglePay() {
      try {
        const googlepay = paypal.Googlepay();
        const config = await googlepay.config();
        if (!config.allowedPaymentMethods) return checkWalletAvailability();

        const script = document.createElement('script');
        script.src = 'https://pay.google.com/gp/p/js/pay.js';
        script.onload = async () => {
          googlePayClient = new google.payments.api.PaymentsClient({
            environment: 'TEST',
            paymentDataCallbacks: {
              onPaymentAuthorized: async (paymentData) => {
                try {
                  const orderId = await createOrder();
                  await googlepay.confirmOrder({
                    orderId,
                    paymentMethodData: paymentData.paymentMethodData,
                  });
                  await onApprove({ orderID: orderId });
                  return { transactionState: 'SUCCESS' };
                } catch {
                  return { transactionState: 'ERROR' };
                }
              },
            },
          });
          const isReady = await googlePayClient.isReadyToPay({
            apiVersion: config.apiVersion,
            apiVersionMinor: config.apiVersionMinor,
            allowedPaymentMethods: config.allowedPaymentMethods,
          });
          if (!isReady.result) return checkWalletAvailability();

          const btn = googlePayClient.createButton({
            buttonSizeMode: 'fill',
            onClick: async () => {
              const amount = getAmount();
              if (!amount) return alert('Please enter an amount first');
              await googlePayClient.loadPaymentData({
                apiVersion: config.apiVersion,
                apiVersionMinor: config.apiVersionMinor,
                allowedPaymentMethods: config.allowedPaymentMethods,
                transactionInfo: {
                  currencyCode: 'AUD',
                  totalPriceStatus: 'FINAL',
                  totalPrice: amount,
                },
                merchantInfo: config.merchantInfo,
                callbackIntents: ['PAYMENT_AUTHORIZATION'],
              });
            },
          });
          btn.style.width = '100%';
          document.getElementById('google-pay-button-container').appendChild(btn);
        };
        document.head.appendChild(script);
      } catch (_) {
        checkWalletAvailability();
      }
    }

    function checkWalletAvailability() {
      const appleEmpty = !document.getElementById('apple-pay-button-container').children.length;
      const googleEmpty = !document.getElementById('google-pay-button-container').children.length;
      if (appleEmpty && googleEmpty) {
        document.getElementById('no-wallet-msg').style.display = 'block';
      }
    }

    function showResult(msg, isError = false) {
      const el = document.getElementById('result-message');
      el.textContent = msg;
      el.className = isError ? 'error' : 'success';
    }
  </script>
</body>
</html>
```

---

### Task 7: onboard-return.html — Onboard 完成页

**Files:**
- Create: `demo/connected-path/onboard-return.html`

- [ ] **Step 1: 创建 onboard-return.html**

```html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Onboarding Complete</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #f0f2f5; display: flex; justify-content: center; align-items: center; min-height: 100vh; padding: 20px; }
    .card { background: #fff; border-radius: 20px; padding: 48px 36px; max-width: 480px; width: 100%; text-align: center; box-shadow: 0 4px 24px rgba(0,0,0,.08); }
    .icon { width: 80px; height: 80px; border-radius: 50%; background: #d4edda; display: flex; align-items: center; justify-content: center; margin: 0 auto 24px; }
    .icon svg { width: 40px; height: 40px; stroke: #155724; stroke-width: 2.5; fill: none; }
    .icon-fail { background: #f8d7da; }
    .icon-fail svg { stroke: #721c24; }
    h2 { font-size: 26px; color: #155724; margin-bottom: 10px; }
    h2.fail { color: #721c24; }
    .dealer-name { font-size: 20px; font-weight: 700; color: #003087; margin-bottom: 8px; }
    p { color: #666; font-size: 14px; margin-bottom: 8px; }
    .info-box { background: #f8f9fa; border-radius: 12px; padding: 20px; margin: 20px 0; text-align: left; }
    .info-row { display: flex; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid #eee; font-size: 14px; }
    .info-row:last-child { border-bottom: none; }
    .info-row .label { color: #888; }
    .info-row .value { font-weight: 600; word-break: break-all; }
    .checkout-box { background: #f0f7ff; border: 1px solid #c5d5ff; border-radius: 10px; padding: 14px; margin: 16px 0; word-break: break-all; font-size: 13px; color: #003087; }
    .checkout-label { font-size: 12px; color: #888; margin-bottom: 6px; font-weight: 600; }
    .btn { display: inline-block; padding: 14px 32px; background: #003087; color: #fff; border: none; border-radius: 10px; font-size: 16px; font-weight: 600; cursor: pointer; text-decoration: none; margin-top: 8px; }
    .btn:hover { background: #002070; }
    .btn-copy { background: #0070ba; color: #fff; border: none; padding: 6px 14px; border-radius: 6px; font-size: 12px; cursor: pointer; margin-top: 8px; }
  </style>
</head>
<body>
  <div class="card" id="card-content">
    <div class="icon" id="status-icon">
      <svg viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"></polyline></svg>
    </div>
    <h2 id="status-title">Onboarding Complete!</h2>
    <p class="dealer-name" id="dealer-name"></p>
    <p id="status-msg">Your PayPal account is now connected to the Connected Path platform.</p>

    <div class="info-box" id="info-box">
      <div class="info-row">
        <span class="label">PayPal Merchant ID</span>
        <span class="value" id="merchant-id-val">—</span>
      </div>
      <div class="info-row">
        <span class="label">Status</span>
        <span class="value" id="status-val">—</span>
      </div>
    </div>

    <div class="checkout-box" id="checkout-box">
      <div class="checkout-label">🔗 Your Checkout Link (share with buyers)</div>
      <div id="checkout-url"></div>
      <button class="btn-copy" onclick="copyCheckout()">Copy Link</button>
    </div>

    <a class="btn" id="go-checkout" href="#">Start Accepting Payments</a>
  </div>

  <script>
    const params = new URLSearchParams(window.location.search);
    const merchantId = params.get('merchantId');
    const name = params.get('name');
    const checkoutUrl = params.get('checkoutUrl');
    const status = params.get('status');
    const isSuccess = status === 'true';

    if (name) document.getElementById('dealer-name').textContent = decodeURIComponent(name);
    if (merchantId) document.getElementById('merchant-id-val').textContent = merchantId;
    document.getElementById('status-val').textContent = isSuccess ? '✓ Active' : '⚠ Pending';

    if (!isSuccess) {
      document.getElementById('status-icon').classList.add('icon-fail');
      document.getElementById('status-icon').innerHTML = '<svg viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';
      document.getElementById('status-title').textContent = 'Authorisation Pending';
      document.getElementById('status-title').classList.add('fail');
      document.getElementById('status-msg').textContent = 'Please complete all steps in your PayPal account to activate payment capabilities.';
    }

    if (checkoutUrl) {
      const url = decodeURIComponent(checkoutUrl);
      document.getElementById('checkout-url').textContent = url;
      document.getElementById('go-checkout').href = url;
    }

    function copyCheckout() {
      const url = document.getElementById('checkout-url').textContent;
      navigator.clipboard.writeText(url).then(() => alert('Link copied!'));
    }
  </script>
</body>
</html>
```

---

## Chunk 4: 验证与收尾

### Task 8: 端到端验证

**Files:** 无新文件，只验证

- [ ] **Step 1: 启动服务器**

```bash
cd /Users/haolu/Desktop/payment_local/demo/connected-path
node server.js
```

Expected:
```
Connected Path server — http://localhost:3003
Platform Client ID: AR3GUyFNee...
```

- [ ] **Step 2: 验证管理后台**

浏览器打开 `http://localhost:3003`
- ✅ 页面正常加载，显示"经销商列表"（空）
- ✅ 点"添加经销商" → 弹出 Modal，输入名称后点"生成邀请链接"
- ✅ 返回邀请链接（格式：`http://localhost:3003/onboard?token=xxx`）

- [ ] **Step 3: 验证 Onboard 流程**

1. 复制邀请链接，浏览器新标签打开
2. ✅ 自动跳转到 PayPal Sandbox onboard 页面
3. 用 Sandbox Buyer 账号完成授权
4. ✅ 跳转回 `/onboard-return.html`，显示 Merchant ID 和 checkout 链接
5. 管理后台刷新，✅ 经销商状态变为"✓ 已入驻"

- [ ] **Step 4: 验证结账页**

打开 `http://localhost:3003/checkout.html?id=DEALER_MERCHANT_ID`
- ✅ 显示经销商名称
- ✅ 输入金额（如 10.00），看到 PayPal 金色按钮
- ✅ PayPal Buttons 支付完成，显示 Capture ID
- ✅ 如在 Chrome，Google Pay 按钮显示
- ✅ 如在 Safari/iOS，Apple Pay 按钮显示
- ✅ Card Fields 渲染，用测试卡 `4032039317984021 / 01/26 / 123` 完成支付

- [ ] **Step 5: 验证 Auth-Assertion（资金到经销商）**

```bash
# 在管理后台创建一笔支付后，用订单 ID 查 PayPal 订单详情
curl https://api.sandbox.paypal.com/v2/checkout/orders/ORDER_ID \
  -H "Authorization: Bearer $(curl -s https://api.sandbox.paypal.com/v1/oauth2/token \
    -u 'AR3GUyFNee1mpko399c0nDYbWd5DAcrvnrk187NGzZ5D1Pw_Rr8dTuxW2RWXJPAeI9tObo2gQcSBSfaI:EJWSpbX4r5CrqQw3_qIrMwDE_ECRJbp7FdqazV_NGTlwVC5xwIf677erZdROcDKRYMLz14uCCTZbpzTb' \
    -d 'grant_type=client_credentials' | python3 -c 'import sys,json; print(json.load(sys.stdin)[\"access_token\"])')"
```

Expected：`purchase_units[0].payee.merchant_id` 等于经销商 Merchant ID（而非平台 ID）。
