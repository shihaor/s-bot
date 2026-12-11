import YAML from 'yaml';

/**
 * 技能结构化定义（Skill Manifest）。
 * 技能不只是长 Prompt：适用场景 / 操作步骤 / 参考资料 / 必须遵守的规范 /
 * 工具调用方式 / 输出模板 / 测试样例，都可以版本化沉淀。
 */

export interface SkillManifest {
  kind: 'sbot-skill';
  schemaVersion: 1;
  basic: {
    /** 目录 ID（小写字母、数字、- 和 _） */
    id?: string;
    name: string;
    description: string;
    version: string;
    owner?: string;
    tags?: string[];
  };
  scenes: string[];
  steps: string[];
  references: string[];
  rules: string[];
  tools: string[];
  output: string;
  tests: string[];
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const arr = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : []);

export function slugifySkill(text: string): string {
  const s = text
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (/^[a-z0-9][a-z0-9_-]*$/.test(s)) return s;
  // 中文名：用拼音不现实，退回时间戳
  return `skill-${Date.now().toString(36)}`;
}

export function emptySkillManifest(): SkillManifest {
  return {
    kind: 'sbot-skill',
    schemaVersion: 1,
    basic: { name: '', description: '', version: '1.0.0', owner: '', tags: [] },
    scenes: [],
    steps: [],
    references: [],
    rules: [],
    tools: [],
    output: '',
    tests: [],
  };
}

function normalize(raw: any): SkillManifest {
  const b = raw?.basic ?? {};
  return {
    kind: 'sbot-skill',
    schemaVersion: 1,
    basic: {
      id: str(b.id) || undefined,
      name: str(b.name),
      description: str(b.description),
      version: str(b.version) || '1.0.0',
      owner: str(b.owner),
      tags: arr(b.tags),
    },
    scenes: arr(raw?.scenes),
    steps: arr(raw?.steps),
    references: arr(raw?.references),
    rules: arr(raw?.rules),
    tools: arr(raw?.tools),
    output: str(raw?.output),
    tests: arr(raw?.tests),
  };
}

export function parseSkillManifest(text: string): { manifest: SkillManifest | null; errors: string[] } {
  let raw: any;
  try {
    raw = YAML.parse(text);
  } catch (e) {
    return { manifest: null, errors: [`YAML 解析失败：${String((e as Error).message ?? e)}`] };
  }
  if (!raw || typeof raw !== 'object') return { manifest: null, errors: ['内容不是有效的对象'] };
  const errors: string[] = [];
  if (raw.kind && raw.kind !== 'sbot-skill') errors.push('kind 必须是 sbot-skill');
  if (raw.schemaVersion !== undefined && Number(raw.schemaVersion) !== 1) errors.push('只支持 schemaVersion: 1');
  const manifest = normalize(raw);
  if (!manifest.basic.name) errors.push('缺少 basic.name');
  if (!manifest.basic.description) errors.push('缺少 basic.description（模型靠它判断什么时候加载）');
  if (!/^\d+\.\d+\.\d+/.test(manifest.basic.version)) errors.push('basic.version 需要形如 1.0.0');
  if (manifest.basic.id && !/^[a-z0-9][a-z0-9_-]*$/.test(manifest.basic.id)) {
    errors.push('basic.id 只能用小写字母、数字、- 和 _');
  }
  return { manifest: errors.length ? null : manifest, errors };
}

export function skillManifestToYaml(m: SkillManifest): string {
  return YAML.stringify(m, { lineWidth: 0 });
}

/** 生成给执行引擎读的 SKILL.md（frontmatter + 固定小节） */
export function skillManifestToMarkdown(m: SkillManifest): string {
  const section = (title: string, items: string[]) => (items.length ? [`## ${title}`, ...items.map((x) => `- ${x}`), ''].join('\n') : '');
  const body = [
    `# ${m.basic.name}`,
    '',
    m.basic.description,
    '',
    section('适用场景', m.scenes),
    section('操作步骤', m.steps),
    section('参考资料', m.references),
    section('必须遵守的规范', m.rules),
    section('工具调用方式', m.tools),
    m.output ? ['## 输出模板', '', '```markdown', m.output, '```', ''].join('\n') : '',
    section('测试样例', m.tests),
  ].filter(Boolean).join('\n');
  return [
    '---',
    `name: ${JSON.stringify(m.basic.name)}`,
    `description: ${JSON.stringify(m.basic.description)}`,
    `version: ${JSON.stringify(m.basic.version)}`,
    '---',
    '',
    body,
    '',
  ].join('\n');
}

/** 从已有 SKILL.md 尽量还原结构化定义（老技能平滑升级） */
export function skillManifestFromMarkdown(id: string, content: string): SkillManifest {
  const m = emptySkillManifest();
  m.basic.id = id;
  const fm = content.match(/^---\n([\s\S]*?)\n---/);
  const fmText = fm?.[1] ?? '';
  const name = fmText.match(/^name:\s*(.+)$/m)?.[1]?.replace(/^["']|["']$/g, '').trim();
  const desc = fmText.match(/^description:\s*(.+)$/m)?.[1]?.replace(/^["']|["']$/g, '').trim();
  const ver = fmText.match(/^version:\s*(.+)$/m)?.[1]?.replace(/^["']|["']$/g, '').trim();
  m.basic.name = name || id;
  m.basic.description = desc || '（待补充：这个技能解决什么问题，模型靠它判断什么时候加载）';
  m.basic.version = ver && /^\d+\.\d+\.\d+/.test(ver) ? ver : '1.0.0';

  const body = fm ? content.slice(fm[0].length) : content;
  const sections = new Map<string, string[]>();
  let current = '';
  for (const line of body.split('\n')) {
    const h = line.match(/^##\s+(.+)$/);
    if (h) {
      current = h[1]!.trim();
      sections.set(current, []);
      continue;
    }
    if (!current) continue;
    const li = line.match(/^\s*[-*]\s+(.+)$/);
    if (li) sections.get(current)!.push(li[1]!.trim());
  }
  const pick = (title: string) => {
    for (const [k, v] of sections) if (k.includes(title)) return v;
    return [];
  };
  m.scenes = pick('适用场景');
  m.steps = pick('操作步骤');
  m.references = pick('参考资料');
  m.rules = pick('必须遵守');
  m.tools = pick('工具调用');
  m.tests = pick('测试样例');
  const out = pick('输出模板');
  if (out.length) m.output = out.join('\n');
  return m;
}
