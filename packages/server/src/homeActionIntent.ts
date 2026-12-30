/**
 * 首页一句话的「工作台动作」识别（纯函数，便于单测）。
 *
 * 关键边界：
 * - 只有「立即给某个具体的人一次性发 Mattermost 私信/传话」才走 mattermost.send 工作台卡片；
 * - 监控/巡检/定时/周期/条件告警、发到频道/群的消息等需要智能体拆解执行或持续运行的任务，一律返回 null，
 *   交由任务链（AI 拆解 → 指派智能体）处理，避免误弹「发 Mattermost 消息」卡片。
 */

export type HomeActionKind =
  | 'theme.configure'
  | 'ragflow.configure'
  | 'server.connect'
  | 'mattermost.configure'
  | 'mattermost.send'
  | 'model.configure'
  | 'seafile.configure'
  | 'gitlab.configure'
  | 'jmeter.configure'
  | 'browser.configure'
  | 'office.configure';

const MATTERMOST_DIRECT_TRIGGER_RE = /(发(?:个|条|送)?(?:消息|私信|私聊)|传话|带句话|捎句话|说一声|留言|通知|告诉|私聊)/;

/** 监控/巡检/定时/周期/告警类任务信号：命中后不应当作“一次性发私信” */
const MONITOR_OR_AUTOMATION_RE = /(监控|监测|巡检|定时|每天|每日|每周|每月|每小时|每隔|定期|周期|自动|告警|报警|是否正常|是否运行|服务状态|业务状态|存活|掉线|宕机|挂了|保活|盯着|持续观察|异常时|不正常)/;

/** 提到 Mattermost 频道/群（而不是某个具体的人） */
const MATTERMOST_CHANNEL_TARGET_RE = /(频道|channel(?:_id)?|群聊|群里|群发)/i;

/** 代词/系统词/频道词，不是可发私信的具体收件人 */
const NON_PERSON_RECIPIENT_RE = /^(?:我|你|您|他|她|它|ta|大家|所有人|有人|别人|某人|频道|群|群聊|mattermost|channel|sbot|s-bot|系统|运维|管理员)$/i;

/**
 * 去掉“发消息：xxx / 发消息，xxx”中冒号或逗号之后的消息正文，只看前半句指令。
 * 这样“给张三发消息：系统监控显示 CPU 偏高”里的“监控”位于正文中，不会误判成监控任务；
 * 而“写个脚本每天给张三发消息”没有正文分隔符，仍会命中定时任务信号。
 */
function stripDirectMessageBody(text: string): string {
  const verbRe = /(?:发(?:个|条|送)?(?:消息|私信|私聊)|传话|带句话|捎句话|说一声|留言)/g;
  let m: RegExpExecArray | null;
  while ((m = verbRe.exec(text))) {
    const rest = text.slice(m.index + m[0].length);
    if (/^\s*[：:，,]/.test(rest)) return text.slice(0, m.index + m[0].length);
  }
  return text;
}

/** 是否像监控/巡检/定时/条件告警任务（这类请求应交给智能体，而不是打开工作台配置或发私信卡片） */
export function looksLikeMonitoringOrAutomationPrompt(text: string): boolean {
  const t = String(text ?? '').trim();
  if (!t) return false;
  const intent = stripDirectMessageBody(t);
  if (MONITOR_OR_AUTOMATION_RE.test(intent)) return true;
  if (/(如果|假如|要是|若是|一旦|只要|当)[\s\S]{0,80}(就|则|的话|时)/.test(t) && /(通知|告诉|提醒|发给|发送|告警|报警)/.test(t)) return true;
  return false;
}

/** 是否在说“发到频道/群”，而不是给某个具体的人发私信 */
export function mentionsMattermostChannelTarget(text: string): boolean {
  return MATTERMOST_CHANNEL_TARGET_RE.test(stripDirectMessageBody(String(text ?? '')));
}

/** 是否是可用于 Mattermost 私信的收件人（排除“我/频道/mattermost/26 位 ID”等非人名词） */
export function isValidMattermostDmRecipient(raw: string): boolean {
  const s = String(raw ?? '').trim().replace(/^@/, '');
  if (!s) return false;
  if (NON_PERSON_RECIPIENT_RE.test(s)) return false;
  if (/^[a-z0-9]{26}$/.test(s)) return false; // Mattermost 的 26 位 ID（用户 ID/频道 ID），不是用户名
  if (/^[\d_.-]+$/.test(s)) return false;
  return true;
}

/** 解析“给某人发 Mattermost 消息/传话”的一句话指令；非私信请求返回 null */
export function parseMattermostSendText(text: string): { recipient: string; message: string } | null {
  const t = String(text ?? '').trim();
  if (!t) return null;
  if (!MATTERMOST_DIRECT_TRIGGER_RE.test(t)) return null;
  // 监控/定时/条件告警、发到频道/群的消息不是“给某人发私信”：返回 null，交给智能体任务链处理
  if (looksLikeMonitoringOrAutomationPrompt(t)) return null;
  if (mentionsMattermostChannelTarget(t)) return null;

  const ascii = t.match(/(?:给|向|帮我和|帮我给|帮我联系|联系|通知(?!到)|私聊|告诉)\s*@?([A-Za-z0-9_.-]{2,40})/);
  const cn = t.match(/(?:给|向|通知(?!到)|联系|私聊|告诉)\s*@?([\u4e00-\u9fa5]{1,8}?)(?=\s*(?:发(?:个|条|送)?(?:消息|私信|私聊)|传话|带句话|捎句话|说一声|说|讲|通知))/);
  const nameMatch = [ascii, cn].find((m): m is RegExpMatchArray => !!m && isValidMattermostDmRecipient(m[1] ?? ''));
  if (!nameMatch || nameMatch.index === undefined) return null;
  const recipient = nameMatch[1]!;
  const afterName = t.slice(nameMatch.index + nameMatch[0].length);
  let message = '';
  const contentMatch = afterName.trim().match(/^(?:发(?:个|条|送)?(?:消息|私信|私聊)?|传话|带句话|捎句话|说一声|留言|说|讲|告诉(?:他|她|TA)?)\s*(?:[：:，,]\s*|(?:说|讲|内容是|内容为)[：:，,\s]*)?([\s\S]*)$/);
  if (contentMatch) message = contentMatch[1]!.trim().replace(/^[：:，,\s]+/, '');
  if (!message) {
    const m = t.match(/[：:，,]\s*(.+)$/);
    if (m) message = m[1]!.trim();
  }
  message = message.replace(/^(?:说|讲|内容是|内容为)[：:，,\s]*/, '').trim();
  return { recipient, message };
}

/** 首页一句话是否命中工作台交互式配置/操作卡片 */
export function detectHomeActionKind(prompt: string): HomeActionKind | null {
  const p = String(prompt ?? '').trim();
  if (!p) return null;
  if (parseMattermostSendText(p)) return 'mattermost.send';
  if (/(主题|配色|深色模式|浅色模式|暗色模式)/.test(p) && /(配置|设置|切换|改|换|调整|选|用)/.test(p)) return 'theme.configure';
  if (/ragflow/i.test(p) && /(配置|配一下|设置|连接|地址|key|密钥|知识库|接入|绑定)/i.test(p)) return 'ragflow.configure';
  if (/(服务器|ssh)/i.test(p) && /(连接|添加|配置|配一下|新建|接入|维护|密钥|生成)/i.test(p)) return 'server.connect';
  if (/(连接|添加|配置).{0,12}(?:\d{1,3}\.){3}\d{1,3}/.test(p)) return 'server.connect';
  if (/mattermost/i.test(p) && /(配置|配一下|设置|连接|地址|token|令牌|桥接|接入|启用|关闭)/i.test(p)) return 'mattermost.configure';
  if (/seafile/i.test(p) && /(配置|配一下|设置|连接|同步|账号|地址)/i.test(p)) return 'seafile.configure';
  if (/gitlab/i.test(p) && /(配置|配一下|设置|连接|地址|token|令牌|接入)/i.test(p)) return 'gitlab.configure';
  if (/jmeter/i.test(p) && /(配置|配一下|设置|路径|启用|安装|压测环境)/i.test(p)) return 'jmeter.configure';
  if (/(office|办公工具|文档工具)/i.test(p) && /(配置|配一下|设置|启用|停用|安装|加载)/i.test(p)) return 'office.configure';
  if (/浏览器/.test(p) && /(配置|配一下|设置|启用|停用|路径|工具包|toolkit|mcp)/i.test(p)) return 'browser.configure';
  if (/(模型服务|大模型|模型)/.test(p) && /(配置|配一下|添加|接入|设置|新建)/.test(p) && !/(主题|任务|智能体)/.test(p)) return 'model.configure';
  return null;
}
