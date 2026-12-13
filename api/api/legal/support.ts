import { VercelRequest, VercelResponse } from '@vercel/node';
import { resolveLegalLocale } from '../../src/utils/locale';

const supportHtmlZh = `<!doctype html>
<html lang="zh-Hans"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>知之支持</title>
<style>body{margin:0;background:#f7f2e8;color:#233332;font:16px/1.8 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif}main{max-width:760px;margin:auto;padding:40px 22px}h1,h2{font-family:"Songti SC",serif}a{color:#0c6964}</style>
</head><body><main>
<h1>知之支持</h1>
<p>如需帮助，请发送邮件至 <a href="mailto:hello@zhizhi.one">hello@zhizhi.one</a>。请描述问题、发生时间及 App 版本；不要发送密码、验证码、银行卡或支付凭据的完整截图。</p>
<h2>会员、知之筹与恢复购买</h2>
<p>知之月付会员与年付会员核心权益完全一致，仅计费周期不同；首次开通年付会员另赠 120 永久有效知之筹（Credits）。不订阅也可按需购买永不过期的知之筹包（120 / 330 / 720 / 1,600 筹），用于单次解锁《流月运书》、全本《双人合盘》或额外解读与追问；会员享全站用筹 85 折。</p>
<p>若购买后权益尚未显示，请确认登录了购买时的知之账号，并在“我的 → 知之会员”中点击“恢复购买”。正在等待 Apple 批准或服务端同步的购买不会重复扣款。</p>
<h2>内容、合盘与额度规则</h2>
<p>所有用户每日均可查看今日时运分数、五维状态、今日综合判断并任选 2 条场景建议，浏览全部 20 张议题大卡与 40 张细读卡预览，永久免费使用双盘冲合连线图谱（最多 3 位关系人）并享 1 次前 2 篇合盘试读，以及过去大年核对、命盘图谱与基础锁屏/桌面小组件。</p>
<p>免费账号每 7 天滚动可新解锁 2 篇大卡全文与 3 篇细读卡全文。知之会员每天畅读全部 5 份今日正文与 10 组延伸问答；每 30 天滚动可新解锁 60 篇大卡全文、12 次大卡追问与 80 篇细读卡全文；每月含 1 册当期五卷《流月运书》及 2 位新对象全本 5 篇《双人合盘》（含每 30 天 10 次关系追问，最多 30 位关系人档案）。</p>
<p>已解锁内容（含已生成的《流月运书》）支持中英双语反复重读，即使会员到期仍可查看，不重复计次；生成失败绝不扣减额度或知之筹。</p>
<h2>管理订阅与退款</h2>
<p>你可以通过 <a href="https://apps.apple.com/account/subscriptions">App Store 管理订阅</a>在当前周期结束前至少 24 小时关闭自动续订，或通过 <a href="https://reportaproblem.apple.com/">Apple 问题报告页面</a>申请退款。是否退款及生效时间由 Apple 处理。</p>
<h2>账号与隐私</h2>
<p>App 内“我的 → 关于与帮助”提供 AI 数据处理授权管理及注销账号入口。注销不会自动取消 Apple 订阅，也不要求先取消订阅才能注销。</p>
<p><a href="https://zhizhi.one/privacy">隐私政策</a> · <a href="https://www.apple.com/legal/internet-services/itunes/dev/stdeula/">使用条款（EULA）</a></p>
</main></body></html>`;

const supportHtmlEn = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ZHIZHI Support</title>
<style>body{margin:0;background:#f7f2e8;color:#233332;font:16px/1.8 -apple-system,BlinkMacSystemFont,"SF Pro Text","Helvetica Neue",sans-serif}main{max-width:760px;margin:auto;padding:40px 22px}h1,h2{font-family:Georgia,"New York",serif}a{color:#0c6964}</style>
</head><body><main>
<h1>ZHIZHI Support</h1>
<p>Need help? Email us at <a href="mailto:hello@zhizhi.one">hello@zhizhi.one</a> with what happened, the approximate time, and your App version. Please never send passwords, verification codes, bank card numbers, or unredacted payment receipts.</p>
<h2>Membership, Credits &amp; Restore Purchases</h2>
<p>Monthly and annual memberships include the exact same core benefits and differ only in billing cycle; first-time annual subscribers also receive +120 permanent welcome Credits. You can also purchase permanent, non-expiring Credit packs (120 / 330 / 720 / 1,600 Credits) to unlock individual 5-volume Monthly Fortune Books, full 5-chapter Synastry reports, or extra readings and follow-ups without subscribing. Members receive 15% off all credit unlocks.</p>
<p>If your benefits have not appeared after purchase, confirm you are signed in to the ZHIZHI account used for the purchase and tap “Restore Purchases” under “Profile → ZHIZHI Membership”. Purchases awaiting Apple approval or server sync never double-charge to unlock.</p>
<h2>Readings, Synastry &amp; Allowances</h2>
<p>All users can view Today’s 240° timing score, 5-area status bars, daily overview, and 2 of 4 scene readings daily, browse previews of all 20 Featured Cards and 40 Close-Read Cards, and enjoy free access to the interactive dual-chart Synastry matrix (up to 3 partner profiles), 1 lifetime 2-chapter Synastry starter reading, Past Calibration, Chart Atlas, and core Lock/Home Screen widgets.</p>
<p>Free accounts can newly unlock 2 full-length Featured Cards and 3 Close-Read Cards per rolling 7-day window. ZHIZHI Members receive all 5 Today readings and 10 daily Q&amp;As every day; 60 Featured Card unlocks, 12 card follow-ups, and 80 Close-Read unlocks per rolling 30-day window; 1 current-month 5-volume Monthly Fortune Book per month; and 2 new full 5-chapter Synastry reports per month (plus 10 relationship Q&amp;As per 30 days and up to 30 partner profiles).</p>
<p>Already unlocked readings—including saved Monthly Fortune Books even after membership expires—can be re-read anytime in English or Chinese without using extra quota or Credits, and failed generations are never counted or charged.</p>
<h2>Manage Subscriptions &amp; Refunds</h2>
<p>You can turn off auto-renewal at least 24 hours before the current period ends via <a href="https://apps.apple.com/account/subscriptions">App Store Subscriptions</a>, or request a refund at <a href="https://reportaproblem.apple.com/">Apple Report a Problem</a>. Refund eligibility and timing are determined by Apple.</p>
<h2>Account &amp; Privacy</h2>
<p>You can manage AI data-processing consent or permanently delete your account under “Profile → About &amp; Help” in the App. Deleting your account does not automatically cancel an Apple subscription, and canceling a subscription is not required before deleting your account.</p>
<p><a href="https://zhizhi.one/en/privacy">Privacy Policy</a> · <a href="https://www.apple.com/legal/internet-services/itunes/dev/stdeula/">Terms of Use (EULA)</a></p>
</main></body></html>`;

export default function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return res.status(405).send('Method not allowed');
  }
  const locale = resolveLegalLocale(req);
  const html = locale === 'en' ? supportHtmlEn : supportHtmlZh;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=3600');
  res.setHeader('Vary', 'Accept-Language');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'");
  return res.status(200).send(req.method === 'HEAD' ? '' : html);
}
