import { VercelRequest, VercelResponse } from '@vercel/node';
import { resolveLegalLocale } from '../../src/utils/locale';

const privacyPolicyHtmlZh = `<!doctype html>
<html lang="zh-Hans">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <title>知之隐私政策</title>
  <style>
    :root { color: #233332; background: #f7f2e8; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; }
    body { margin: 0; }
    main { max-width: 760px; margin: 0 auto; padding: 48px 22px 72px; line-height: 1.75; }
    h1, h2 { font-family: "Songti SC", "STSong", serif; font-weight: 600; }
    h1 { font-size: 34px; margin-bottom: 6px; }
    h2 { font-size: 21px; margin-top: 34px; }
    p, li { font-size: 16px; }
    .meta { color: #667270; font-size: 14px; }
    a { color: #0c6964; }
  </style>
</head>
<body>
<main>
  <h1>知之隐私政策</h1>
  <p class="meta">更新日期：2026 年 12 月 9 日</p>
  <p>本政策说明知之在提供账号、八字档案、个性化内容、会员订阅与永久知之筹（Credits）服务时处理哪些数据、为什么处理，以及你可以如何管理这些数据。</p>

  <h2>我们处理的数据</h2>
  <ul>
    <li>账号与认证信息：邮箱、登录标识、Apple 或 Google 登录返回的必要账号标识。</li>
    <li>你主动填写的资料：昵称、性别、出生日期、时间、地点、八字档案、MBTI、人生阶段、职业或学业场景、关系状态与当前目标。</li>
    <li>服务内容与互动：你查看或打开的内容、收藏、追问、反馈和生成任务状态。</li>
    <li>购买与权益信息：商品标识、Apple 交易标识、App Account Token、会员状态、永久知之筹余额与流水、及已解锁内容。知之筹自购买后永久有效，仅在业务内容成功生成后由服务端原子扣除，失败自动释放。我们不接收你的银行卡或 Apple ID 密码。</li>
    <li>退款核验信息：当你通过 Apple 申请应用内购买退款且 Apple 向我们请求消费事实时，在获得本政策披露与你使用内购服务的同意前提下，我们会向 Apple 提供该笔购买对应的最小必要交付与消耗比例信息（用于核验数字内容是否已交付及消耗比例），以便 Apple 做出退款审核决定。</li>
    <li>必要的技术信息：请求时间、错误日志、服务版本及用于保障账号安全和排查故障的最少技术数据。</li>
  </ul>

  <h2>使用目的</h2>
  <p>这些数据用于创建和保护账号、生成及持续提供个性化内容、同步跨设备状态、恢复购买、处理退款或撤销、预防欺诈、保障服务稳定、回应支持请求，并在去标识或汇总后改进产品质量。</p>

  <h2>第三方服务</h2>
  <p>知之使用 Apple 提供登录与应用内购买能力，使用 Supabase 提供认证和数据库服务，使用 Vercel 托管后端；Google 登录在支持的地区提供。</p>
  <p>集成的 Google 登录 SDK 可能处理姓名、邮箱、电话号码、粗略位置、用户标识、设备标识、使用信息及其他技术信息，用于身份认证和 SDK 分析。其官方隐私清单声明这些数据不用于广告追踪。具体处理还取决于你使用的登录方式和 Google 服务。</p>
  <p>八字建档使用你选择的出生地区及其参考经纬度，作为真太阳时校准依据；这些地区资料也用于生成与你有关的内容。</p>
  <p>在你明确同意后，生成个性化内容所需的出生资料、命盘与时机事实、职业或学业、关系状态、当前关注点及所提交的问题，会通过 OpenRouter 发送给 Google Gemini 模型服务处理。用于生成的请求不包含账号密码或支付卡信息。OpenRouter 和实际模型服务方均是该处理链路的参与方；其数据处理规则请参阅 <a href="https://openrouter.ai/privacy">OpenRouter 隐私政策</a>与 <a href="https://policies.google.com/privacy">Google 隐私政策</a>。</p>
  <p>首次使用个性化内容前，App 会单独说明此项分享并请求同意。你可以拒绝，或在“我的 → 关于与帮助”撤回；撤回后该设备不会继续进入自动生成内容的页面。撤回不会自动删除已保存数据；如需删除账号及关联数据，请使用注销账号功能。</p>

  <h2>数据保存与安全</h2>
  <p>我们在提供服务和履行安全、交易及合规义务所需期间保存数据，并采取访问控制、传输加密、交易签名验证和账号隔离等措施。互联网服务无法保证绝对安全，我们会持续缩小数据范围并修复已知风险。</p>

  <h2>你的选择与权利</h2>
  <p>你可以在 App 内查看或修改个人资料，在“我的 → 关于与帮助”中撤回 AI 数据处理同意，或使用注销账号功能删除账号及关联数据。注销账号不会自动取消 Apple 订阅，你可以通过 App Store 管理订阅；取消订阅不是注销账号的前置条件。部分交易、安全日志或备份可能在履行法定义务或完成系统轮转所需的有限期间内保留。</p>

  <h2>政策更新</h2>
  <p>当产品能力、第三方服务或适用规则发生变化时，我们会更新本政策，并在页面上标明新的生效日期。重大变化会通过 App 内适当方式提示。</p>

  <h2>联系我们</h2>
  <p>如对隐私、数据访问或删除有疑问，请通过 App 内“我的 → 关于与帮助”中的支持入口，或发送邮件至 <a href="mailto:hello@zhizhi.one">hello@zhizhi.one</a> 联系我们。</p>
</main>
</body>
</html>`;

const privacyPolicyHtmlEn = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <title>ZhiZhi Privacy Policy</title>
  <style>
    :root { color: #233332; background: #f7f2e8; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", sans-serif; }
    body { margin: 0; }
    main { max-width: 760px; margin: 0 auto; padding: 48px 22px 72px; line-height: 1.75; }
    h1, h2 { font-family: Georgia, "New York", "Times New Roman", serif; font-weight: 600; }
    h1 { font-size: 34px; margin-bottom: 6px; }
    h2 { font-size: 21px; margin-top: 34px; }
    p, li { font-size: 16px; }
    .meta { color: #667270; font-size: 14px; }
    a { color: #0c6964; }
  </style>
</head>
<body>
<main>
  <h1>ZhiZhi Privacy Policy</h1>
  <p class="meta">Last updated: December 9, 2026</p>
  <p>This Privacy Policy explains what data ZhiZhi processes when providing accounts, Bazi profiles, personalized readings, membership subscriptions, and permanent credit packs, why we process it, and how you can manage your data.</p>

  <h2>Data We Process</h2>
  <ul>
    <li>Account and authentication data: email address, sign-in identifiers, and essential account identifiers returned by Sign in with Apple or Google Sign-In.</li>
    <li>Information you enter voluntarily: display name, gender, birth date, birth time, birthplace, Bazi profiles, MBTI, life stage, work or study context, relationship status, and current focus or goals.</li>
    <li>Service content and interactions: readings you view or unlock, saved favorites, follow-up questions, feedback, and generation task status.</li>
    <li>Purchases and entitlements: product identifiers, Apple transaction identifiers, App Account Token, membership status, permanent credit balance and ledger records, and unlocked readings. Purchased credits never expire and are deducted server-side only after content is successfully delivered (and automatically released if generation fails). We never receive your bank card details or Apple ID password.</li>
    <li>Refund review disclosures: when you request an In-App Purchase refund through Apple and Apple sends a consumption inquiry, with your consent under this policy we share minimal delivery and consumption ratio information for that transaction with Apple so Apple can process your refund request accurately.</li>
    <li>Essential technical data: request timestamps, error logs, service version, and minimal technical metadata required for account security and troubleshooting.</li>
  </ul>

  <h2>How We Use Your Data</h2>
  <p>We use this data to create and protect your account, generate and deliver personalized readings, sync your state across devices, restore purchases, handle refunds or revocations, prevent fraud, maintain service reliability, respond to support requests, and improve product quality using de-identified or aggregated metrics.</p>

  <h2>Third-Party Services</h2>
  <p>ZhiZhi uses Apple for sign-in and In-App Purchases, Supabase for authentication and database storage, and Vercel for backend hosting; Google Sign-In is provided in supported regions.</p>
  <p>The integrated Google Sign-In SDK may process name, email address, phone number, coarse location, user identifiers, device identifiers, usage data, and related diagnostics for authentication and SDK analytics. Google’s official privacy manifest states that this data is not used for advertising tracking. Actual processing also depends on the sign-in method and Google services you use.</p>
  <p>Bazi profile setup uses your selected birth region and its reference latitude/longitude to calibrate True Solar Time; that birthplace context is also used when generating readings relevant to your chart.</p>
  <p>With your explicit consent, the birth profile details, Bazi chart and timing facts, work or study context, relationship status, current focus, and questions required to generate personalized readings are sent through OpenRouter to Google Gemini model services for processing. Generation requests never include account passwords or payment card details. Both OpenRouter and the underlying model provider participate in this processing chain; please review the <a href="https://openrouter.ai/privacy">OpenRouter Privacy Policy</a> and the <a href="https://policies.google.com/privacy">Google Privacy Policy</a>.</p>
  <p>Before personalized content is generated for the first time, the App explains this data sharing separately and requests your consent. You may decline, or withdraw consent at any time under “Me → About &amp; Help”; once withdrawn, that device will no longer enter pages that automatically generate AI readings. Withdrawing consent does not automatically delete previously saved data; to delete your account and associated data, please use Delete Account.</p>

  <h2>Data Retention and Security</h2>
  <p>We retain data for as long as needed to provide the service and fulfill security, transaction, and legal obligations, applying access controls, transport encryption, cryptographic transaction verification, and per-account isolation. No internet service can guarantee absolute security, and we continually minimize data scope and remediate identified risks.</p>

  <h2>Your Choices and Rights</h2>
  <p>Within the App, you can view or edit your profile information, withdraw AI data-processing consent under “Me → About &amp; Help”, or permanently delete your account and associated data using Delete Account. Deleting your ZhiZhi account does not automatically cancel an active Apple subscription—you can manage subscriptions in the App Store, and canceling a subscription is not a prerequisite for deleting your account. Limited transaction records, security logs, or backups may remain for a bounded period required by law or routine backup rotation.</p>

  <h2>Updates to This Policy</h2>
  <p>When product capabilities, third-party processors, or applicable requirements change, we will update this Privacy Policy and post the new effective date on this page. Material changes will be highlighted within the App.</p>

  <h2>Contact Us</h2>
  <p>If you have questions about privacy, data access, or deletion, please reach out via Support under “Me → About &amp; Help” in the App or email <a href="mailto:hello@zhizhi.one">hello@zhizhi.one</a>.</p>
</main>
</body>
</html>`;

export default function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return res.status(405).send('Method not allowed');
  }

  const locale = resolveLegalLocale(req);
  const html = locale === 'en' ? privacyPolicyHtmlEn : privacyPolicyHtmlZh;

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=3600');
  res.setHeader('Vary', 'Accept-Language');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'");
  return req.method === 'HEAD' ? res.status(200).send('') : res.status(200).send(html);
}
