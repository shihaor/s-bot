import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Card, Empty, Flex, Input, Modal, Spin, Tag, Typography } from 'antd';
import type { InputRef } from 'antd';
import { ImportOutlined, PlusOutlined, ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import { fetchOpencodeSkills, fetchSettings, importSkillFile, patchSettings, type OpencodeSkill } from './api';
import AntdThemeProvider from './AntdThemeProvider';
import SkillCoach from './SkillCoach';
import { SkillManifestDialog } from './SkillManifestDialog';
import './skills-antd.css';

const GROUP_ORDER = ['内置', '全局', 'Claude 兼容', 'Agents 兼容', '项目', '工作区'] as const;

function sourceOf(path: string): { label: string; hint: string } {
  const p = path.replace(/\\/g, '/');
  if (p.startsWith('/builtin/')) return { label: '内置', hint: '执行引擎自带' };
  if (p.includes('/.config/opencode/skills/')) return { label: '全局', hint: '~/.config/opencode/skills' };
  if (p.includes('/.claude/skills/')) return { label: 'Claude 兼容', hint: '~/.claude/skills' };
  if (p.includes('/.agents/skills/')) return { label: 'Agents 兼容', hint: '~/.agents/skills' };
  if (p.includes('/.opencode/skills/')) return { label: '项目', hint: '.opencode/skills' };
  return { label: '工作区', hint: '自定义 skill 目录' };
}

export default function SkillsPage() {
  const [skills, setSkills] = useState<OpencodeSkill[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [manifestFor, setManifestFor] = useState<{ id: string; name: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [coachOpen, setCoachOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const [importing, setImporting] = useState(false);
  const fileRef = useRef<InputRef | null>(null);
  /** 已共享到技术组件中心的技能 id */
  const [sharedSkills, setSharedSkills] = useState<string[]>([]);

  useEffect(() => {
    void fetchSettings()
      .then((s) => setSharedSkills(s.sbotSharedSkills ?? []))
      .catch(() => { /* ignore */ });
  }, []);

  async function toggleShared(id: string) {
    const next = sharedSkills.includes(id)
      ? sharedSkills.filter((x) => x !== id)
      : [...sharedSkills, id];
    setSharedSkills(next);
    try {
      await patchSettings({ sbotSharedSkills: next });
      setNotice(next.includes(id) ? '已共享到技术组件中心' : '已取消共享');
    } catch (e) {
      setSharedSkills(sharedSkills);
      setNotice(String(e));
    }
  }

  async function load() {
    setLoading(true);
    setError(null);
    try {
      setSkills(await fetchOpencodeSkills());
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(timer);
  }, [copied]);

  const filtered = useMemo(() => {
    const kw = query.trim().toLowerCase();
    if (!kw) return skills;
    return skills.filter((s) =>
      [s.id, s.name, s.description ?? '', s.path].join(' ').toLowerCase().includes(kw),
    );
  }, [skills, query]);

  const groups = useMemo(() => {
    const map = new Map<string, OpencodeSkill[]>();
    for (const s of filtered) {
      const { label } = sourceOf(s.path);
      const list = map.get(label) ?? [];
      list.push(s);
      map.set(label, list);
    }
    return GROUP_ORDER
      .map((label) => ({ label, items: map.get(label) ?? [] }))
      .filter((g) => g.items.length > 0);
  }, [filtered]);

  const current = openId ? skills.find((s) => s.id === openId) ?? null : null;

  async function copyContent(skill: OpencodeSkill) {
    try {
      await navigator.clipboard.writeText(skill.content);
      setCopied(true);
    } catch {
      setError('复制失败，浏览器可能禁用了剪贴板');
    }
  }

  async function importSkillFromFile(file: File) {
    setNotice('');
    setError(null);
    setImporting(true);
    try {
      const content = await file.text();
      if (!content.trim()) throw new Error('文件是空的');
      // 从文件名推断 ID：<id>-SKILL.md / SKILL.md
      let id = file.name.replace(/\.md$/i, '').replace(/-SKILL$/i, '').trim();
      if (!id || /^SKILL$/i.test(id)) {
        const m = content.match(/^name:\s*(.+)$/m);
        const guess = (m?.[1] ?? '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
        const input = window.prompt('给这个技能起一个英文 ID（小写字母、数字、- 或 _）', guess || '');
        if (!input) return;
        id = input.trim();
      }
      try {
        const r = await importSkillFile({ id, content });
        setNotice(r.duplicate ? `技能「${r.id}」已存在于本地，已跳过重复导入` : `已导入技能：${r.id}`);
      } catch (e) {
        const msg = String((e as Error).message ?? e);
        if (msg.includes('已存在') && window.confirm(`${msg}\n\n要覆盖吗？`)) {
          const r = await importSkillFile({ id, content, overwrite: true });
          setNotice(`已覆盖技能：${r.id}`);
        } else {
          throw e;
        }
      }
      await load();
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setImporting(false);
      if (fileRef.current?.input) fileRef.current.input.value = '';
    }
  }

  return (
    <AntdThemeProvider>
      <div className="page skills">
        <div className="page-head skill-page-head">
          <div className="skill-page-title">
            <Typography.Title level={2} style={{ margin: 0, fontSize: 20 }}>技能</Typography.Title>
            <Typography.Paragraph type="secondary" style={{ margin: '4px 0 0' }}>
              模型按描述判断什么时候加载。可以手动放 SKILL.md，也可以让技能教练带你新建。
            </Typography.Paragraph>
          </div>
          <Flex className="head-actions skill-head-actions" gap={8} wrap align="center">
            <Input
              className="skill-search"
              placeholder="搜索技能"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              prefix={<SearchOutlined />}
              allowClear
            />
            <Button icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>
              刷新
            </Button>
            <Input
              ref={fileRef}
              type="file"
              accept=".md,text/markdown"
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void importSkillFromFile(f);
              }}
            />
            <Button icon={<ImportOutlined />} loading={importing} onClick={() => fileRef.current?.input?.click()}>
              导入技能
            </Button>
            <Button type="primary" icon={<PlusOutlined />} onClick={() => setCoachOpen(true)}>
              新增技能
            </Button>
          </Flex>
        </div>

        {notice && <Alert type="success" showIcon title={notice} style={{ marginBottom: 14, maxWidth: 1000 }} />}

        {error && (
          <Alert
            type="error"
            showIcon
            title={error}
            style={{ marginBottom: 16, maxWidth: 1000 }}
            action={<Button className="btn" onClick={() => void load()}>重试</Button>}
          />
        )}

        {loading && skills.length === 0 ? (
          <div className="skill-loading">
            <Spin size="small" />
            <Typography.Text type="secondary">正在读取技能（首次会启动引擎，可能要几秒）</Typography.Text>
          </div>
        ) : groups.length === 0 ? (
          <div className="skill-empty">
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={(
                <>
                  <Typography.Title level={5} style={{ margin: '0 0 6px', fontSize: 13 }}>
                    {error ? '没读到技能' : skills.length ? '没有匹配的技能' : '还没有发现技能'}
                  </Typography.Title>
                  <Typography.Paragraph type="secondary" style={{ margin: 0, fontSize: 11.5, lineHeight: 1.9 }}>
                    把 <Typography.Text code>SKILL.md</Typography.Text> 放到{' '}
                    <Typography.Text code>~/.config/opencode/skills/&lt;id&gt;/</Typography.Text>{' '}
                    或项目的 <Typography.Text code>.opencode/skills/</Typography.Text> 下，然后点「刷新」。
                  </Typography.Paragraph>
                </>
              )}
            />
          </div>
        ) : (
          groups.map((group) => (
            <section key={group.label} className="skill-group">
              <Flex className="skill-group-head" align="center" gap={8} wrap>
                <Typography.Title level={5} className="skill-group-title">{group.label}</Typography.Title>
                <Tag className="skill-group-count">{group.items.length}</Tag>
                <Typography.Text type="secondary" className="skill-group-hint">
                  {sourceOf(group.items[0]!.path).hint}
                </Typography.Text>
              </Flex>
              <div className="skill-grid">
                {group.items.map((s) => (
                  <Card
                    key={s.id}
                    className="skill-card"
                    hoverable
                    role="button"
                    tabIndex={0}
                    onClick={() => setOpenId(s.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setOpenId(s.id);
                      }
                    }}
                  >
                    <div className="skill-card-head">
                      <div className="skill-card-avatar">{s.name.slice(0, 1).toUpperCase()}</div>
                      <div className="skill-card-title-wrap">
                        <Typography.Text className="skill-card-title" strong title={s.name}>{s.name}</Typography.Text>
                        <Typography.Text className="skill-card-id" type="secondary" title={s.id}>{s.id}</Typography.Text>
                      </div>
                    </div>
                    <Typography.Paragraph className="skill-card-desc" title={s.description || undefined}>
                      {s.description || '这个技能没有写描述，模型不会自动发现它。'}
                    </Typography.Paragraph>
                    <div className="skill-card-foot">
                      <Tag color={s.autoinvoke === false ? 'warning' : 'success'} className="skill-card-status">
                        {s.autoinvoke === false ? '仅手动调用' : '可自动调用'}
                      </Tag>
                      <Typography.Text className="skill-card-path" type="secondary" title={s.path}>
                        {s.path}
                      </Typography.Text>
                    </div>
                  </Card>
                ))}
              </div>
            </section>
          ))
        )}

        {current && (
          <Modal
            open={!!current}
            onCancel={() => setOpenId(null)}
            width={640}
            destroyOnHidden
            title={<Typography.Title level={5} style={{ margin: 0, fontSize: 15 }}>{current.name}</Typography.Title>}
            footer={(
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
                {current.path.replace(/\\/g, '/').includes('/skills/') && (
                  <Button className="btn" onClick={() => setManifestFor({ id: current.id, name: current.name })}>
                    结构化定义 / 版本
                  </Button>
                )}
                <Button className="btn" onClick={() => void copyContent(current)}>
                  {copied ? '已复制' : '复制全文'}
                </Button>
                <Button
                  type={sharedSkills.includes(current.id) ? 'default' : 'primary'}
                  className={`btn ${sharedSkills.includes(current.id) ? '' : 'primary'}`}
                  onClick={() => void toggleShared(current.id)}
                >
                  {sharedSkills.includes(current.id) ? '取消共享' : '共享到技术组件中心'}
                </Button>
                <Button className="btn" onClick={() => setOpenId(null)}>关闭</Button>
              </div>
            )}
            styles={{ body: { maxHeight: '64vh', overflowY: 'auto' } }}
          >
            <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>
              {current.id} · {current.path}
            </Typography.Paragraph>
            <div className="skill-meta">
              <Tag color="blue" className="skill-tag">{sourceOf(current.path).label}</Tag>
              <Tag
                color={current.autoinvoke === false ? 'warning' : 'success'}
                className={`skill-tag ${current.autoinvoke === false ? 'manual' : ''}`}
              >
                {current.autoinvoke === false ? '只能手动加载' : '模型可自动调用'}
              </Tag>
            </div>
            {current.description && (
              <Typography.Paragraph className="skill-desc">{current.description}</Typography.Paragraph>
            )}
            <pre className="skill-content">{current.content}</pre>
          </Modal>
        )}

        {coachOpen && (
          <SkillCoach
            onClose={() => setCoachOpen(false)}
            onToast={(m) => setNotice(m)}
            onSaved={(name) => {
              setCoachOpen(false);
              setNotice(`技能「${name}」已写入，正在刷新…`);
              void load().then(() => {
                window.setTimeout(() => setNotice(''), 4000);
              });
            }}
          />
        )}

        {manifestFor && (
          <SkillManifestDialog
            skill={manifestFor}
            onClose={() => setManifestFor(null)}
            onSaved={() => { void load(); }}
            onToast={(m) => setNotice(m)}
          />
        )}
      </div>
    </AntdThemeProvider>
  );
}
