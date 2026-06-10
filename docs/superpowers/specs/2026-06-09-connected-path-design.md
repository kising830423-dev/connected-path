# Connected Path — 车企平台 + 经销商支付方案 Design Spec

**日期：** 2026-06-09
**场景：** 车企作为 PayPal Platform，经销商作为 Sub Seller，买家在经销商结账页支付（AUD）
**架构：** 单服务器 monorepo，前端 V5 SDK，后端 Orders v2

---

## 1. 项目结构

```
demo/connected-path/
├── server.js              ← Express 后端（所有 API + 静态文件）
├── index.html             ← 车企管理后台（经销商列表 + 入驻管理）
├── checkout.html          ← 买家结账页（V5 SDK，AUD）
├── onboard-return.html    ← 经销商 onboard 完成回跳页
├── dealers.json           ← 经销商数据（JSON 文件）
├── package.json
└── .env.local
```

---

## 2. 环境变量（.env.local）

```bash
PAYPAL_ENV=sandbox
PAYPAL_CLIENT_ID=AR3GUyFNee1mpko399c0nDYbWd5DAcrvnrk187NGzZ5D1Pw_Rr8dTuxW2RWXJPAeI9tObo2gQcSBSfaI
PAYPAL_CLIENT_SECRET=EJWSpbX4r5CrqQw3_qIrMwDE_ECRJbp7FdqazV_NGTlwVC5xwIf677erZdROcDKRYMLz14uCCTZbpzTb
PAYPAL_PARTNER_ID=   ← 平台的 PayPal Merchant ID（Partner ID）
PAYPAL_BN_CODE=      ← BN 归因码（可选）
PORT=3001
```

---

## 3. 服务端 API 路由

| Method | Path | 说明 |
|--------|------|------|
| `GET` | `/` | 管理后台 index.html |
| `GET` | `/checkout` | 买家结账页 checkout.html |
| `GET` | `/onboard/return` | PayPal onboard 回调处理 → onboard-return.html |
| `GET` | `/api/client-id` | 返回平台 clientId + bnCode（V5 SDK 加载用）|
| `GET` | `/api/dealers` | 列出所有经销商 |
| `GET` | `/api/dealers/:id` | 获取单个经销商信息（checkout 页用）|
| `POST` | `/api/dealers/onboard` | 创建 PPCP referral，返回 actionUrl + 邀请链接 |
| `POST` | `/api/orders/create` | 代经销商创建订单 |
| `POST` | `/api/orders/capture` | 代经销商捕获支付 |

---

## 4. 经销商数据结构（dealers.json）

```json
{
  "dealers": [
    {
      "trackingId": "dealer_abc123",
      "merchantId": "XXXXX",
      "name": "Sydney CBD Motors",
      "status": "active",
      "inviteToken": "tok_xyz789",
      "onboardedAt": "2026-06-09T10:00:00.000Z"
    }
  ]
}
```

| 字段 | 说明 |
|------|------|
| `trackingId` | 平台生成的唯一追踪 ID |
| `merchantId` | PayPal 分配的经销商 Merchant ID（onboard 后获取）|
| `name` | 经销商名称 |
| `status` | `pending`（未完成）/ `active`（已完成）|
| `inviteToken` | 邀请链接 token |

---

## 5. Onboard 流程

### 5.1 PPCP Referral 请求体

```json
POST /v2/customer/partner-referrals

{
  "tracking_id": "dealer_abc123",
  "preferred_language_code": "en-AU",
  "operations": [{
    "operation": "API_INTEGRATION",
    "api_integration_preference": {
      "rest_api_integration": {
        "integration_method": "PAYPAL",
        "integration_type": "THIRD_PARTY",
        "third_party_details": {
          "features": [
            "PAYMENT",
            "REFUND",
            "ACCESS_MERCHANT_INFORMATION"
          ]
        }
      }
    }
  }],
  "products": ["PPCP", "PAYMENT_METHODS"],
  "capabilities": [
    "APPLE_PAY",
    "GOOGLE_PAY"
  ],
  "legal_consents": [{ "type": "SHARE_DATA_CONSENT", "granted": true }],
  "partner_config_override": {
    "return_url": "http://localhost:3001/onboard/return"
  }
}
```

**Products 说明：**
- `PPCP` → 包含 PayPal 钱包 + ACDC（Advanced Card Processing 内置）
- `PAYMENT_METHODS` → 解锁 Apple Pay + Google Pay capabilities

**Features 说明：**
- `PAYMENT` — 代经销商收款（必须）
- `REFUND` — 代经销商退款
- `ACCESS_MERCHANT_INFORMATION` — 查询 onboard 状态（必须）

**移除的 features：**
- `PARTNER_FEE` — 无平台手续费，不需要
- `DELAY_FUNDS_DISBURSEMENT` — 全款直接到经销商，不需要
- 4 个 `DISPUTE_*` — 本 demo 不演示争议管理

### 5.2 Onboard 时序

```
管理员                    Server                      PayPal
  │                          │                            │
  ├─ 填写经销商名称 ─────────►│                            │
  │                          ├─ POST /v2/customer/        │
  │                          │  partner-referrals ───────►│
  │                          │◄─ { action_url } ──────────│
  │◄─ 邀请链接（复制发给经销商）┤                            │
  │                          │                            │
经销商点击邀请链接             │                            │
  ├─ GET /onboard?token=xxx─►│                            │
  │                          ├─ 302 redirect ────────────►PayPal Onboard UI
  │                          │                            │ 经销商登录/注册
  │                          │                            │ 授权 PPCP 能力
  │◄────────────────────── GET /onboard/return ───────────│
  │                          ├─ 同步 merchant_id          │
  │                          │  (ACCESS_MERCHANT_INFO API)│
  │                          ├─ 更新 dealers.json         │
  │◄─ 显示成功页面 ───────────│                            │
```

### 5.3 管理后台功能

- 显示所有经销商列表（名称、状态、merchantId）
- 「添加经销商」→ 填名称 → 生成邀请链接（可复制）
- 每个经销商有「进入结账页」按钮 → 跳转 `checkout.html?id=MERCHANT_ID`
- 经销商状态：`pending`（橙色）/ `active`（绿色）

---

## 6. 结账页（checkout.html）

### 6.1 页面入口

`checkout.html?id=DEALER_MERCHANT_ID`

经销商将此链接分享给买家（或贴在展厅二维码）。

### 6.2 V5 SDK 加载（PPCP 模式）

```html
<script
  src="https://www.paypal.com/sdk/js
    ?client-id=PLATFORM_CLIENT_ID
    &merchant-id=DEALER_MERCHANT_ID
    &components=buttons,card-fields,applepay,googlepay
    &currency=AUD"
  data-partner-attribution-id="BN_CODE"
></script>
```

| 参数 | 说明 |
|------|------|
| `client-id` | 平台 Client ID（车企身份）|
| `merchant-id` | 经销商 Merchant ID（资金收款方）|
| `currency` | AUD（澳洲市场）|
| `components` | buttons,card-fields,applepay,googlepay |
| `data-partner-attribution-id` | BN 归因码 |

### 6.3 订单创建（代经销商）

```
POST /api/orders/create
Body: { merchantId, amount }

服务端构建 PayPal 请求:
{
  "intent": "CAPTURE",
  "purchase_units": [{
    "amount": { "currency_code": "AUD", "value": "120.00" },
    "payee": { "merchant_id": "DEALER_MERCHANT_ID" }
  }]
}

Headers:
  Authorization: Bearer PLATFORM_TOKEN
  PayPal-Auth-Assertion: <base64 JWT>
  PayPal-Partner-Attribution-Id: BN_CODE
```

### 6.4 Auth-Assertion JWT 构造

```javascript
function getAuthAssertion(merchantId) {
  const header  = Buffer.from('{"alg":"none"}').toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    iss: PLATFORM_CLIENT_ID,
    payer_id: merchantId,
  })).toString('base64url');
  return `${header}.${payload}.`;
}
```

### 6.5 支付方式渲染顺序

```
SDK onload
  ├── paypal.Buttons().render('#paypal-btn')     ← PayPal 钱包
  ├── paypal.CardFields().mount(...)              ← ACDC 信用卡
  ├── if (ApplePay 可用) → Apple Pay 按钮        ← Safari/iOS 专属
  └── if (GooglePay 可用) → Google Pay 按钮      ← Chrome/Android
```

### 6.6 结账页 UI 布局

```
┌─────────────────────────────────────┐
│  🚗 Sydney CBD Motors               │
│  Connected Path — Powered by PayPal │
├─────────────────────────────────────┤
│  金额（AUD）  [  120.00          ]  │
│  描述（可选） [  车辆定金        ]  │
├─────────────────────────────────────┤
│  [ PayPal 按钮（金色）            ] │
│  ─────────── or ───────────         │
│  [ Apple Pay ]   [ Google Pay ]     │
│  ─────────── or ───────────         │
│  卡号  [____________________]       │
│  到期  [____]   CVV  [____]         │
│  [       用卡支付（AUD）         ]  │
└─────────────────────────────────────┘
```

---

## 7. 平台资金流向

```
买家付款（AUD 120.00）
      │
      ▼
  PayPal Platform（车企）
      │ PayPal-Auth-Assertion
      │ payee.merchant_id = 经销商
      ▼
  经销商 PayPal 账户（全额到账）
      │
      │ 无 platform_fee / 无 DELAY_FUNDS_DISBURSEMENT
      ▼
  经销商直接结算（AUD 120.00）
```

---

## 8. 关键技术约束

| 约束 | 说明 |
|------|------|
| Apple Pay | 仅在 Safari 且域名已注册 Apple Pay Merchant ID 时显示 |
| Google Pay | 仅在 Chrome / Android 显示 |
| ACDC | 需要经销商 onboard 时申请了 `PPCP` 产品 |
| Auth-Assertion | 每次 create/capture 都需要携带，否则资金不到经销商 |
| merchant-id in SDK | SDK 加载时必须带 merchant-id，否则 Apple/Google Pay 不知道收款方 |
