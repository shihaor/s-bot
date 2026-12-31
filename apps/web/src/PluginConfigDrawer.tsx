import { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Drawer,
  Flex,
  Form,
  Input,
  InputNumber,
  Select,
  Space,
  Switch,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  CheckCircleOutlined,
  CloudUploadOutlined,
  DeleteOutlined,
  ExperimentOutlined,
  LinkOutlined,
  PoweroffOutlined,
  SaveOutlined,
} from '@ant-design/icons';
import {
  savePluginConfig,
  sharePluginToCenter,
  testPlugin,
  uninstallPlugin,
  type PluginConfigField,
  type PluginSummary,
} from './api';

interface Props {
  plugin: PluginSummary | null;
  onClose: () => void;
  onUpdated: (plugin: PluginSummary) => void;
  onRemoved: (id: string) => void;
  onToast: (msg: string) => void;
  onConfirm: (opts: { title: string; message: string; danger?: boolean; onConfirm: () => void }) => void;
}

type FormValue = string | boolean;

function buildForm(plugin: PluginSummary): Record<string, FormValue> {
  const values: Record<string, FormValue> = {};
  for (const f of plugin.fields) {
    if (f.secret) values[f.key] = '';
    else if (f.type === 'switch') values[f.key] = plugin.values[f.key] === true;
    else values[f.key] = String(plugin.values[f.key] ?? f.default ?? '');
  }
  return values;
}

function drawerStatus(plugin: PluginSummary): { text: string; color: string } {
  if (!plugin.enabled) {
    return plugin.configured ? { text: '已停用', color: 'default' } : { text: '待配置', color: 'warning' };
  }
  return plugin.configured ? { text: '已启用', color: 'success' } : { text: '待补全配置', color: 'warning' };
}

/** 插件配置抽屉：在插件面板点击本地插件卡片/配置按钮后从右侧滑出，动态渲染 plugin.json 配置项 */
export function PluginConfigDrawer({ plugin, onClose, onUpdated, onRemoved, onToast, onConfirm }: Props) {
  const [form, setForm] = useState<Record<string, FormValue>>({});
  const [busy, setBusy] = useState('');
  const [testMsg, setTestMsg] = useState('');
  const [shareMsg, setShareMsg] = useState('');

  // 关闭动画期间保留上一次的插件信息，避免抽屉内容瞬间变空
  const lastPluginRef = useRef<PluginSummary | null>(null);
  if (plugin) lastPluginRef.current = plugin;
  const view = plugin ?? lastPluginRef.current;

  useEffect(() => {
    if (plugin) {
      setForm(buildForm(plugin));
      setTestMsg('');
      setShareMsg('');
    }
  }, [plugin?.id, plugin?.updatedAt]);

  const status = view ? drawerStatus(view) : null;

  function setValue(key: string, value: FormValue) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  async function save(enable?: boolean) {
    if (!plugin || busy) return;
    setBusy(enable === false ? 'disable' : enable === true ? 'enable' : 'save');
    try {
      const next = await savePluginConfig(plugin.id, {
        values: form,
        ...(enable === undefined ? {} : { enabled: enable }),
      });
      onUpdated(next);
      if (enable === true) onToast(`插件「${plugin.name}」配置已保存并启用，执行引擎已重载`);
      else if (enable === false) onToast(`插件「${plugin.name}」已停用`);
      else onToast(next.enabled ? `插件「${plugin.name}」配置已保存，执行引擎已重载` : `插件「${plugin.name}」配置已保存，启用后生效`);
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    } finally {
      setBusy('');
    }
  }

  async function runTest() {
    if (!plugin || busy) return;
    setBusy('test');
    setTestMsg('检测中…');
    try {
      const r = await testPlugin(plugin.id);
      const text = r.ok ? `检测通过：${r.detail || '配置完整'}` : `检测失败：${r.error || '未知错误'}`;
      setTestMsg(text);
      onToast(text);
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      setTestMsg(`检测失败：${msg}`);
      onToast(msg);
    } finally {
      setBusy('');
    }
  }

  async function share() {
    if (!plugin || busy) return;
    setBusy('share');
    try {
      const r = await sharePluginToCenter(plugin.id);
      if (r.ok) {
        const text = `已共享到技术组件中心 v${r.version || plugin.version}${r.notified ? '，已发布消息中心通知' : ''}${r.marketUrl ? `；市场地址 ${r.marketUrl}` : ''}`;
        setShareMsg(text);
        onToast(`插件「${plugin.name}」已共享到技术组件中心${r.notified ? '并触发发布通知' : ''}`);
      } else {
        const text = `共享失败：${r.error || '未知错误'}`;
        setShareMsg(text);
        onToast(text);
      }
    } catch (e) {
      const text = `共享失败：${String((e as Error)?.message ?? e)}`;
      setShareMsg(text);
      onToast(text);
    } finally {
      setBusy('');
    }
  }

  function remove() {
    if (!plugin || busy) return;
    const p = plugin;
    onConfirm({
      title: '卸载插件',
      message: `确定卸载「${p.name}」？会同时删除插件自带的 ${p.agents.length} 个智能体、${p.skills.length} 个技能和插件配置文件，执行引擎将重载。`,
      danger: true,
      onConfirm: async () => {
        setBusy('remove');
        try {
          await uninstallPlugin(p.id);
          onRemoved(p.id);
          onClose();
          onToast(`插件「${p.name}」已卸载`);
        } catch (e) {
          onToast(String((e as Error)?.message ?? e));
        } finally {
          setBusy('');
        }
      },
    });
  }

  function renderField(f: PluginConfigField, p: PluginSummary) {
    const val = form[f.key] ?? (f.secret ? '' : f.type === 'switch' ? false : String(f.default ?? ''));
    const extra = f.help ? (
      <Typography.Text type="secondary" className="plugin-field-help">{f.help}</Typography.Text>
    ) : undefined;

    if (f.type === 'switch') {
      return (
        <Form.Item
          key={f.key}
          className="plugin-field-switch"
          label={f.label}
          required={!!f.required}
          extra={extra}
        >
          <Switch checked={val === true} onChange={(checked) => setValue(f.key, checked)} />
        </Form.Item>
      );
    }
    if (f.type === 'select') {
      return (
        <Form.Item key={f.key} label={f.label} required={!!f.required} extra={extra}>
          <Select
            value={String(val)}
            options={(f.options ?? []).map((o) => ({ label: o.label, value: o.value }))}
            onChange={(v) => setValue(f.key, v)}
            placeholder={f.placeholder || '请选择'}
            showSearch
            optionFilterProp="label"
          />
        </Form.Item>
      );
    }
    if (f.type === 'textarea') {
      return (
        <Form.Item key={f.key} label={f.label} required={!!f.required} extra={extra}>
          <Input.TextArea
            autoSize={{ minRows: 3, maxRows: 8 }}
            value={String(val)}
            onChange={(e) => setValue(f.key, e.target.value)}
            placeholder={f.placeholder || ''}
          />
        </Form.Item>
      );
    }
    if (f.type === 'number') {
      return (
        <Form.Item key={f.key} label={f.label} required={!!f.required} extra={extra}>
          <InputNumber
            style={{ width: '100%' }}
            stringMode
            value={String(val) === '' ? null : String(val)}
            onChange={(v) => setValue(f.key, v == null ? '' : String(v))}
            placeholder={f.placeholder || ''}
          />
        </Form.Item>
      );
    }

    const isSecret = f.secret === true || f.type === 'password';
    const secretSaved = isSecret && p.secretsSet[f.key];
    const fieldExtra = (secretSaved || f.help) ? (
      <>
        {secretSaved && (
          <Typography.Text type="secondary" className="plugin-field-help">
            密钥已加密保存，界面不会回显；留空表示不修改。
          </Typography.Text>
        )}
        {f.help && (
          <Typography.Text type="secondary" className="plugin-field-help">{f.help}</Typography.Text>
        )}
      </>
    ) : undefined;

    return (
      <Form.Item key={f.key} label={f.label} required={!!f.required} extra={fieldExtra}>
        {isSecret ? (
          <Input.Password
            value={String(val)}
            onChange={(e) => setValue(f.key, e.target.value)}
            placeholder={secretSaved ? '已设置（不回显，留空保持不变）' : (f.placeholder || '')}
            autoComplete="new-password"
          />
        ) : (
          <Input
            type={f.type === 'url' ? 'url' : 'text'}
            value={String(val)}
            onChange={(e) => setValue(f.key, e.target.value)}
            placeholder={f.placeholder || ''}
            autoComplete="off"
            prefix={f.type === 'url' ? <LinkOutlined /> : undefined}
          />
        )}
      </Form.Item>
    );
  }

  return (
    <Drawer
      open={!!plugin}
      onClose={onClose}
      width="min(520px, 96vw)"
      classNames={{ root: 'plugin-drawer-ant' }}
      styles={{
        root: { top: 'var(--titlebar-h)' },
        header: { padding: '14px 18px', borderBottom: '1px solid var(--border-soft)' },
        body: { padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: 12 },
        footer: { padding: '12px 16px', borderTop: '1px solid var(--border-soft)', background: 'var(--bg-soft)' },
      }}
      title={view ? (
        <div className="plugin-title">
          <span className="plugin-icon">{view.icon || '🧩'}</span>
          <div className="plugin-drawer-title-main">
            <div className="plugin-name-row">
              <Typography.Text strong className="plugin-drawer-name">{view.name}</Typography.Text>
              <Tag className="plugin-mini-tag">v{view.version}</Tag>
              {status && <Tag color={status.color} className="plugin-status-tag">{status.text}</Tag>}
            </div>
            <Typography.Paragraph type="secondary" className="plugin-desc" ellipsis={{ rows: 2 }}>
              {view.description || '（插件没有填写描述）'}
            </Typography.Paragraph>
            <Flex className="plugin-tags" gap={4} wrap>
              {view.builtin && <Tag className="plugin-mini-tag">默认插件</Tag>}
              {view.author && <Tag className="plugin-mini-tag">作者 {view.author}</Tag>}
              {view.agents.length > 0 && <Tag className="plugin-mini-tag">智能体 {view.agents.length}</Tag>}
              {view.skills.length > 0 && <Tag className="plugin-mini-tag">技能 {view.skills.length}</Tag>}
              {view.mcpServers.length > 0 && <Tag className="plugin-mini-tag">MCP {view.mcpServers.length}</Tag>}
            </Flex>
          </div>
        </div>
      ) : null}
      extra={view ? (
        <Tooltip title="共享插件到技术组件中心">
          <Button
            className="plugin-share-btn"
            icon={<CloudUploadOutlined />}
            loading={busy === 'share'}
            disabled={!!busy && busy !== 'share'}
            onClick={() => void share()}
          >
            {busy === 'share' ? '共享中…' : '共享到中心'}
          </Button>
        </Tooltip>
      ) : null}
      footer={view ? (
        <Flex className="plugin-drawer-foot" justify="space-between" align="center" gap={8} wrap="nowrap">
          <Space size={6} wrap={false} className="plugin-drawer-foot-actions">
            <Button
              icon={<ExperimentOutlined />}
              loading={busy === 'test'}
              disabled={!!busy && busy !== 'test'}
              onClick={() => void runTest()}
            >
              {busy === 'test' ? '检测中…' : '测试'}
            </Button>
            {!view.builtin && (
              <Button
                danger
                icon={<DeleteOutlined />}
                loading={busy === 'remove'}
                disabled={!!busy && busy !== 'remove'}
                onClick={remove}
              >
                {busy === 'remove' ? '卸载中…' : '卸载'}
              </Button>
            )}
          </Space>
          <Space size={6} wrap={false} className="plugin-drawer-foot-actions main">
            <Button
              icon={<SaveOutlined />}
              loading={busy === 'save'}
              disabled={!!busy && busy !== 'save'}
              onClick={() => void save()}
            >
              {busy === 'save' ? '保存中…' : '保存配置'}
            </Button>
            {view.enabled ? (
              <Button
                icon={<PoweroffOutlined />}
                loading={busy === 'disable'}
                disabled={!!busy && busy !== 'disable'}
                onClick={() => void save(false)}
              >
                {busy === 'disable' ? '处理中…' : '停用'}
              </Button>
            ) : (
              <Button
                type="primary"
                icon={<CheckCircleOutlined />}
                loading={busy === 'enable'}
                disabled={!!busy && busy !== 'enable'}
                onClick={() => void save(true)}
              >
                保存并启用
              </Button>
            )}
          </Space>
        </Flex>
      ) : null}
    >
      {view && (
        <>
          {view.agents.length > 0 && (
            <div className="plugin-agents">
              <Typography.Text type="secondary">自带智能体：</Typography.Text>
              <Flex wrap gap={6} className="plugin-agent-list">
                {view.agents.map((a) => (
                  <Tooltip key={a.id} title={a.description || a.role}>
                    <Tag className="plugin-agent-tag">
                      {a.name}
                      <Typography.Text type="secondary" className="plugin-agent-role">{a.role}</Typography.Text>
                    </Tag>
                  </Tooltip>
                ))}
              </Flex>
            </div>
          )}

          {view.fields.length > 0 ? (
            <Form layout="vertical" className="plugin-form-ant" requiredMark>
              {view.fields.map((f) => renderField(f, view))}
            </Form>
          ) : (
            <Alert type="info" showIcon message="该插件没有需要填写的配置项，点击「保存并启用」即可生效。" />
          )}

          {!view.configured && view.missingFields.length > 0 && (
            <Alert type="warning" showIcon message={`待填写必填配置：${view.missingFields.join('、')}`} />
          )}
          {shareMsg && (
            <Alert
              type={shareMsg.startsWith('已共享') ? 'success' : 'error'}
              showIcon
              message={shareMsg}
              closable
              onClose={() => setShareMsg('')}
            />
          )}
          {testMsg && (
            <Alert
              type={testMsg === '检测中…' ? 'info' : testMsg.startsWith('检测通过') ? 'success' : 'error'}
              showIcon
              message={testMsg}
              closable={testMsg !== '检测中…'}
              onClose={() => setTestMsg('')}
            />
          )}

          <Typography.Text type="secondary" className="plugin-drawer-foot-note">
            安装于 {new Date(view.installedAt).toLocaleString('zh-CN')} · 更新于 {new Date(view.updatedAt).toLocaleString('zh-CN')}
          </Typography.Text>
        </>
      )}
    </Drawer>
  );
}
