import { useEffect, useRef, useState } from 'react';
import type { ModelInfo } from '@sbot/shared';
import { Button, Checkbox, Input, Select, Switch } from 'antd';
import AntdThemeProvider from './AntdThemeProvider';
import { PluginSettingsCard } from './PluginSettingsCard';
import { getThemeMode, onThemeChange, setThemeMode, type ThemeMode } from './theme';
import {
  createModel,
  deleteModel,
  detectOpencode,
  fetchKbDatasets,
  createKbDataset,
  deleteKbDataset,
  fetchRagflowDocuments,
  fetchRagflowChunks,
  fetchBrowserInfo,
  fetchBrowserKitStatus,
  fetchBrowserKitInstallState,
  installBrowserKit,
  type BrowserKitStatus,
  type BrowserKitInstallState,
  openBrowserDir,
  fetchOfficeStatus,
  fetchOfficeInstallState,
  installOfficeTool,
  type OfficeInstallState,
  disableOfficeTool,
  fetchKbStatus,
  fetchImportableModels,
  fetchMattermostStatus,
  fetchMattermostChannels,
  type MattermostChannel,
  fetchModels,
  fetchModelIds,
  fetchModelServiceStatus,
  type ModelServiceStatus,
  fetchOpencodeModels,
  fetchOpencodeStatus,
  fetchSettings,
  fetchSeafileStatus,
  fetchSeafileRepos,
  testSeafileConnection,
  triggerSeafileSync,
  unlockSeafileFiles,
  dismissSeafileLockedFiles,
  type SeafileMapping,
  type TlsException,
  type SeafileRepoInfo,
  type SeafileStatusData,
  type SeafileUnlockResult,
  fetchSbotReportStatus,
  testGitlab,
  installOpencodeRuntime,
  openOpencodeDataDir,
  patchSettings,
  checkJmeterConfig,
  type JmeterCheckResult,
  testPenpotConfig,
  fetchPenpotStatus,
  type PenpotTestResult,
  reportToCenterNow,
  saveEnabledKbs,
  setDefaultModel,
  syncModelsToOpencode,
  testModel,
  updateModel,
  uploadRagflowDocuments,
  deleteRagflowDocuments,
  updateRagflowChunk,
  type AppSettingsData,
  type ImportableModel,
  type KbDataset,
  type MattermostMeta,
  type OpencodeCandidate,
  type RagflowChunk,
  type RagflowDocument,
  type BrowserToolkitInfo,
  type OfficeStatus,
  type OpencodeModel,
  type OpencodeStatusData,
  type SbotReportStatus,
} from './api';

interface Props {
  onToast: (m: string) => void;
  onSaved: () => void;
  onKbChanged?: () => void;
  /** Mattermost 配置保存后触发单点登录 */
  onMattermostSaved?: (canSso: boolean) => void;
  onConfirm: (opts: { title: string; message: string; danger?: boolean; onConfirm: () => void }) => void;
}

interface ModelForm {
  id?: string;
  name: string;
  model: string;
  baseUrl: string;
  apiKey: string;
  tools: boolean;
  stream: boolean;
  /** 厂商预设 id，仅表单辅助，不入库 */
  provider?: string;
  /** 厂商能力：不支持的功能要禁用对应开关 */
  canTools?: boolean;
  canStream?: boolean;
}

/** 主流厂商预设：OpenAI 兼容接口，选厂商即内置 baseUrl + 默认模型，用户只填 Key */
const PROVIDER_PRESETS: Array<{ id: string; name: string; baseUrl: string; model: string; tools: boolean; stream: boolean }> = [
  { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', tools: true, stream: true },
  { id: 'qwen', name: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', tools: true, stream: true },
  { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o', tools: true, stream: true },
  { id: 'anthropic', name: 'Anthropic Claude', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-20250514', tools: true, stream: true },
  { id: 'google', name: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.0-flash', tools: true, stream: true },
  { id: 'moonshot', name: 'Moonshot Kimi', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k', tools: true, stream: true },
  { id: 'zhipu', name: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-plus', tools: true, stream: true },
  { id: 'siliconflow', name: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', model: 'deepseek-ai/DeepSeek-V3', tools: true, stream: true },
  { id: 'ollama', name: 'Ollama 本地', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5', tools: false, stream: true },
];

const EMPTY_MODEL: ModelForm = {
  name: '',
  model: '',
  baseUrl: '',
  apiKey: '',
  tools: true,
  stream: true,
  provider: 'custom',
  canTools: true,
  canStream: true,
};

export default function SettingsPage({ onToast, onSaved, onKbChanged, onMattermostSaved, onConfirm }: Props) {
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [form, setForm] = useState<ModelForm | null>(null);
  const [modelIdOptions, setModelIdOptions] = useState<string[] | null>(null);
  const [modelIdBusy, setModelIdBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [testMsg, setTestMsg] = useState<Record<string, string>>({});

  const [settings, setSettings] = useState<AppSettingsData | null>(null);
  const [ocStatus, setOcStatus] = useState<OpencodeStatusData | null>(null);
  const [ocUrl, setOcUrl] = useState('');
  const [ocBin, setOcBin] = useState('');
  const [ocBusy, setOcBusy] = useState(false);
  const [ocCandidates, setOcCandidates] = useState<OpencodeCandidate[]>([]);
  const [ocScanBusy, setOcScanBusy] = useState(false);
  const [kbStatus, setKbStatus] = useState<{ ok: boolean; configured: boolean; baseUrl: string; error?: string; datasets?: number } | null>(null);
  const [kbs, setKbs] = useState<KbDataset[]>([]);
  const [kbManageOpen, setKbManageOpen] = useState(false);
  const [newKbName, setNewKbName] = useState('');
  const [kbCreateBusy, setKbCreateBusy] = useState(false);
  const [kbBusy, setKbBusy] = useState(false);
  /* ---- 知识库文件管理 ---- */
  const [docKb, setDocKb] = useState<KbDataset | null>(null);
  const [docs, setDocs] = useState<RagflowDocument[]>([]);
  const [docsBusy, setDocsBusy] = useState(false);
  const [docBusy, setDocBusy] = useState(false);
  const docFileRef = useRef<HTMLInputElement>(null);
  /* ---- 分块查看/编辑 ---- */
  const [chunkDoc, setChunkDoc] = useState<RagflowDocument | null>(null);
  const [chunks, setChunks] = useState<RagflowChunk[]>([]);
  const [chunksBusy, setChunksBusy] = useState(false);
  const [chunkBusy, setChunkBusy] = useState(false);
  const [editingChunk, setEditingChunk] = useState<RagflowChunk | null>(null);
  const [editContent, setEditContent] = useState('');
  const [editKeywords, setEditKeywords] = useState('');
  const [rfUrl, setRfUrl] = useState('http://10.200.25.16:8080');
  const [rfKey, setRfKey] = useState('');
  /* ---- Seafile → RAGFlow 同步 ---- */
  const [sfUrl, setSfUrl] = useState('');
  const [sfUser, setSfUser] = useState('');
  const [sfPass, setSfPass] = useState('');
  const [sfMappings, setSfMappings] = useState<SeafileMapping[]>([]);
  const [sfEnabled, setSfEnabled] = useState(false);
  const [sfMinutes, setSfMinutes] = useState(30);
  const [sfExts, setSfExts] = useState('pdf,docx,doc,xlsx,xls,pptx,ppt,md,txt,html,htm');
  const [sfMaxMb, setSfMaxMb] = useState(100);
  const [sfDedup, setSfDedup] = useState(true);
  const [sfRepos, setSfRepos] = useState<SeafileRepoInfo[]>([]);
  const [sfStatus, setSfStatus] = useState<SeafileStatusData | null>(null);
  const [sfBusy, setSfBusy] = useState(false);
  const [sfReposBusy, setSfReposBusy] = useState(false);
  const [sfLogOpen, setSfLogOpen] = useState(false);
  const [sfUnlockOpen, setSfUnlockOpen] = useState(false);
  const [sfUnlockKeys, setSfUnlockKeys] = useState<string[]>([]);
  const [sfUnlockPassword, setSfUnlockPassword] = useState('');
  const [sfUnlockBusy, setSfUnlockBusy] = useState(false);
  const [sfUnlockResults, setSfUnlockResults] = useState<SeafileUnlockResult[]>([]);
  const [sfUnlockError, setSfUnlockError] = useState('');
  const [sfDismissBusy, setSfDismissBusy] = useState(false);
  const [importables, setImportables] = useState<ImportableModel[]>([]);
  const [importOpen, setImportOpen] = useState(false);
  const [importPicked, setImportPicked] = useState<Set<string>>(new Set());
  const [ocModels, setOcModels] = useState<OpencodeModel[]>([]);
  const [ocModelsBusy, setOcModelsBusy] = useState(false);
  const [ocModelsOpen, setOcModelsOpen] = useState(false);
  const [ocPicked, setOcPicked] = useState<Set<string>>(new Set());
  const [theme, setTheme] = useState<ThemeMode>(getThemeMode());
  useEffect(() => onThemeChange(setTheme), []);
  const [mmUrl, setMmUrl] = useState('');
  const [mmToken, setMmToken] = useState('');
  const [mmClientId, setMmClientId] = useState('');
  const [mmClientSecret, setMmClientSecret] = useState('');
  const [mmBridgeEnabled, setMmBridgeEnabled] = useState(true);
  const [mmReplyPolicy, setMmReplyPolicy] = useState<'off' | 'all' | 'allowlist' | 'keywords'>('off');
  const [mmReplyPersona, setMmReplyPersona] = useState('');
  const [mmReplyAllow, setMmReplyAllow] = useState('');
  const [mmReplyKeywords, setMmReplyKeywords] = useState('');
  const [mmStatus, setMmStatus] = useState<MattermostMeta | null>(null);
  const [mmBusy, setMmBusy] = useState(false);
  const [mmChannelId, setMmChannelId] = useState('');
  const [mmChannelName, setMmChannelName] = useState('');
  const [mmChannels, setMmChannels] = useState<MattermostChannel[]>([]);
  const [mmChannelsBusy, setMmChannelsBusy] = useState(false);

  /* ---- 技术组件中心 ---- */
  const [sbotUrl, setSbotUrl] = useState('');
  const [sbotBusy, setSbotBusy] = useState(false);
  const [sbotStatus, setSbotStatus] = useState<SbotReportStatus | null>(null);
  /* ---- GitLab ---- */
  const [glUrl, setGlUrl] = useState('');
  const [glToken, setGlToken] = useState('');
  const [glBusy, setGlBusy] = useState(false);
  const [glStatus, setGlStatus] = useState<string>('');
  const [gitUser, setGitUser] = useState('');
  const [gitToken, setGitToken] = useState('');
  const [gitCredBusy, setGitCredBusy] = useState(false);
  /* ---- 浏览器操作（Playwright MCP） ---- */
  const [browserEnabled, setBrowserEnabled] = useState(false);
  const [browserCmd, setBrowserCmd] = useState('');
  const [browserDir, setBrowserDir] = useState('');
  const [browserPath, setBrowserPath] = useState('');
  const [browserInfo, setBrowserInfo] = useState<BrowserToolkitInfo | null>(null);
  const [browserKit, setBrowserKit] = useState<BrowserKitStatus | null>(null);
  const [browserKitInstall, setBrowserKitInstall] = useState<BrowserKitInstallState | null>(null);
  const [kitBusy, setKitBusy] = useState(false);
  const [browserDetecting, setBrowserDetecting] = useState(false);
  const [browserBusy, setBrowserBusy] = useState(false);
  /* ---- Office 工具 ---- */
  const [office, setOffice] = useState<OfficeStatus | null>(null);
  const [officeBusy, setOfficeBusy] = useState(false);
  const [officeInstall, setOfficeInstall] = useState<OfficeInstallState | null>(null);
  /* ---- JMeter 压测 MCP ---- */
  const [jmeterEnabled, setJmeterEnabled] = useState(false);
  const [jmeterPath, setJmeterPath] = useState('');
  const [jmeterJavaHome, setJmeterJavaHome] = useState('');
  const [jmeterBusy, setJmeterBusy] = useState(false);
  const [jmeterCheck, setJmeterCheck] = useState<JmeterCheckResult | null>(null);
  /* ---- Penpot 设计 MCP ---- */
  const [penpotEnabled, setPenpotEnabled] = useState(false);
  const [penpotUrl, setPenpotUrl] = useState('http://10.200.26.183:9001/');
  const [penpotKey, setPenpotKey] = useState('');
  const [penpotKeySet, setPenpotKeySet] = useState(false);
  const [penpotBusy, setPenpotBusy] = useState(false);
  const [penpotTest, setPenpotTest] = useState<PenpotTestResult | null>(null);
  const [penpotWaiting, setPenpotWaiting] = useState(false);
  const penpotPollRef = useRef<number | null>(null);
  const penpotPollUrlRef = useRef('');
  const penpotPollDeadlineRef = useRef(0);
  const penpotPollBusyRef = useRef(false);
  /* ---- HTTPS 受信站点（内网自签证书） ---- */
  const [tlsExceptions, setTlsExceptions] = useState<TlsException[]>([]);
  const [tlsOriginInput, setTlsOriginInput] = useState('');
  const [tlsModeInput, setTlsModeInput] = useState<'ca' | 'insecure'>('insecure');
  const [tlsCaInput, setTlsCaInput] = useState('');
  const [tlsBusy, setTlsBusy] = useState(false);
  /* ---- 模型服务并发与路由 ---- */
  const [modelMaxConc, setModelMaxConc] = useState('4');
  const [modelPerConc, setModelPerConc] = useState('2');
  const [modelSchedStatus, setModelSchedStatus] = useState<ModelServiceStatus | null>(null);
  const [modelSchedBusy, setModelSchedBusy] = useState(false);
  /* ---- 配置项搜索 ---- */
  const [settingQuery, setSettingQuery] = useState('');
  const settingsPaneRef = useRef<HTMLDivElement>(null);

  /* ---- 软件更新（详细内容在右上角弹窗里，这里只保留版本号和手动检查） ---- */
  const [appVersion, setAppVersion] = useState('');
  const [updateBusy, setUpdateBusy] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<{ latest?: string; hasUpdate?: boolean; minVersion?: string; belowMin?: boolean; error?: string } | null>(null);

  useEffect(() => {
    const sbot = (window as unknown as { sbot?: any }).sbot;
    if (!sbot?.appInfo) return;
    void sbot.appInfo()
      .then((info: { version: string }) => setAppVersion(info.version))
      .catch(() => { /* 老版本没有这个接口 */ });
  }, []);

  const [autoLaunch, setAutoLaunch] = useState<{ supported: boolean; enabled: boolean; dev?: boolean; error?: string } | null>(null);
  const [autoLaunchBusy, setAutoLaunchBusy] = useState(false);
  useEffect(() => {
    const sbot = (window as unknown as { sbot?: any }).sbot;
    if (!sbot?.getAutoLaunch) return;
    void sbot.getAutoLaunch()
      .then((st: { supported: boolean; enabled: boolean; dev?: boolean; error?: string }) => setAutoLaunch(st))
      .catch(() => setAutoLaunch({ supported: true, enabled: false, error: '读取开机自启状态失败' }));
    const off = sbot.onAutoLaunchChanged?.((st: { supported: boolean; enabled: boolean; dev?: boolean; error?: string }) => {
      setAutoLaunch(st);
    });
    return () => { off?.(); };
  }, []);

  async function toggleAutoLaunch() {
    const sbot = (window as unknown as { sbot?: any }).sbot;
    if (!sbot?.setAutoLaunch || !autoLaunch || autoLaunchBusy) return;
    setAutoLaunchBusy(true);
    try {
      const next = !autoLaunch.enabled;
      const r = await sbot.setAutoLaunch(next) as { ok: boolean; supported?: boolean; enabled?: boolean; dev?: boolean; error?: string };
      setAutoLaunch({ supported: r.supported !== false, enabled: !!r.enabled, dev: r.dev, error: r.error });
      if (r.ok) onToast(r.enabled ? '已开启开机自启（登录后直接显示首页）' : '已关闭开机自启');
      else onToast(r.error || '设置开机自启失败');
    } catch (e) {
      onToast(String(e));
    } finally {
      setAutoLaunchBusy(false);
    }
  }

  async function checkUpdate() {
    const sbot = (window as unknown as { sbot?: any }).sbot;
    if (!sbot?.checkUpdate) {
      onToast('只有桌面客户端支持检查更新');
      return;
    }
    setUpdateBusy(true);
    try {
      const r = await sbot.checkUpdate();
      if (r?.error) {
        onToast(r.error);
      } else if (r?.hasUpdate) {
        setUpdateInfo(r);
        // 交给右上角的更新弹窗去展示和下载
        window.dispatchEvent(new CustomEvent('sbot:update-available', { detail: r }));
      } else {
        setUpdateInfo(r ?? null);
        onToast(`已是最新版本 v${r?.current ?? ''}`.trim());
      }
    } catch (e) {
      onToast(String(e));
    } finally {
      setUpdateBusy(false);
    }
  }

  async function refresh() {
    try {
      setModels(await fetchModels());
    } catch (e) {
      onToast(String(e));
    }
  }

  async function refreshSchedulerStatus(showError = false) {
    try {
      setModelSchedStatus(await fetchModelServiceStatus());
    } catch (e) {
      if (showError) onToast(String(e));
    }
  }

  async function saveModelScheduler() {
    setModelSchedBusy(true);
    try {
      await patchSettings({
        modelMaxConcurrency: Math.min(32, Math.max(1, Math.round(Number(modelMaxConc) || 4))),
        modelPerModelConcurrency: Math.min(16, Math.max(1, Math.round(Number(modelPerConc) || 2))),
      });
      await refreshSchedulerStatus();
      onToast('模型并发设置已保存');
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    } finally {
      setModelSchedBusy(false);
    }
  }

  useEffect(() => {
    void refreshSchedulerStatus();
    const timer = window.setInterval(() => {
      if (!document.hidden) void refreshSchedulerStatus();
    }, 4000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function loadImportables(showToast = false) {
    try {
      setImportables(await fetchImportableModels());
    } catch (e) {
      if (showToast) onToast(String(e));
    }
  }

  /** 机器人可发消息的 Mattermost 频道 */
  async function loadMmChannels(showToast = false) {
    setMmChannelsBusy(true);
    try {
      const list = await fetchMattermostChannels();
      setMmChannels(list);
      if (showToast) onToast(list.length ? `已加载 ${list.length} 个频道` : '机器人还没加入任何频道，请先在 Mattermost 里把机器人拉进频道');
    } catch (e) {
      if (showToast) onToast(String(e));
    } finally {
      setMmChannelsBusy(false);
    }
  }

  /** opencode 内置模型目录（含免费模型） */
  async function loadOpencodeModels() {
    setOcModelsBusy(true);
    try {
      setOcModels(await fetchOpencodeModels());
    } catch (e) {
      onToast(`读不到执行引擎模型：${String((e as Error).message ?? e)}`);
    } finally {
      setOcModelsBusy(false);
    }
  }

  /** 批量导入 opencode 内置模型（免费模型走 opencode 鉴权，无需 Key） */
  async function importOpencodeModels(list: OpencodeModel[]) {
    let n = 0;
    for (const m of list) {
      const model = `${m.providerID}/${m.modelID}`;
      if (models.some((x) => x.baseUrl === 'opencode://' && x.model === model)) continue;
      await createModel({ name: m.name, model, baseUrl: 'opencode://', apiKey: '', tools: true, stream: true });
      n++;
    }
    await refresh();
    onSaved();
    onToast(n ? `已添加 ${n} 个模型` : '选中的模型都已在列表里');
  }

  /** 把 opencode 配置里的模型导入 S-BOT；所有智能体共用这份模型列表 */
  async function importModels(list: ImportableModel[]) {
    let n = 0;
    for (const m of list) {
      if (!m.baseUrl) {
        onToast(`${m.name} 没有 Base URL，跳过`);
        continue;
      }
      if (models.some((x) => x.model === m.model && x.baseUrl === m.baseUrl)) continue;
      await createModel({ name: m.name, model: m.model, baseUrl: m.baseUrl, apiKey: '', tools: true, stream: true });
      n++;
    }
    await refresh();
    onSaved();
    onToast(n ? `已导入 ${n} 个模型，记得补 API Key` : '没有新模型可导入');
    return n;
  }

  async function loadRuntime() {
    try {
      const [s, oc] = await Promise.all([fetchSettings(), fetchOpencodeStatus()]);
      setSettings(s);
      setOcUrl(s.opencodeUrl);
      setOcBin(s.opencodeBin ?? '');
      setRfUrl(s.ragflowBaseUrl);
      setRfKey(s.ragflowApiKey);
      setSfUrl(s.seafileUrl ?? '');
      setSfUser(s.seafileUsername ?? '');
      setSfPass(s.seafilePassword ?? '');
      setSfMappings(Array.isArray(s.seafileMappings) ? s.seafileMappings : []);
      setSfEnabled(s.seafileSyncEnabled === true);
      setSfMinutes(Number(s.seafileSyncMinutes) || 30);
      setSfExts(s.seafileIncludeExts ?? 'pdf,docx,doc,xlsx,xls,pptx,ppt,md,txt,html,htm');
      setSfMaxMb(Number(s.seafileMaxFileMb) || 100);
      setSfDedup(s.seafileDedupByHash !== false);
      setMmUrl(s.mattermostUrl ?? '');
      setMmToken(s.mattermostToken ?? '');
      setMmClientId(s.mattermostClientId ?? '');
      setMmClientSecret(s.mattermostClientSecret ?? '');
      setMmBridgeEnabled(s.mattermostBridgeEnabled !== false);
      setMmReplyPolicy(s.mattermostAutoReplyPolicy ?? 'off');
      setMmReplyPersona(s.mattermostAutoReplyPersona ?? '');
      setMmReplyAllow(s.mattermostAutoReplyAllowList ?? '');
      setMmReplyKeywords(s.mattermostAutoReplyKeywords ?? '');
      setMmChannelId(s.mattermostChannelId ?? '');
      setMmChannelName(s.mattermostChannelName ?? '');
      setSbotUrl(s.sbotCenterUrl ?? '');
      setGlUrl(s.gitlabBaseUrl ?? '');
      setGlToken(s.gitlabToken ?? '');
      setGitUser(s.gitCredentialUsername ?? '');
      setGitToken(s.gitCredentialToken ?? '');
      setBrowserEnabled(s.browserEnabled === true);
      setBrowserCmd(s.browserMcpCommand ?? '');
      setBrowserDir(s.browserMcpDir ?? '');
      setBrowserPath(s.browserPath ?? '');
      setJmeterEnabled(s.jmeterEnabled === true);
      setJmeterPath(s.jmeterPath ?? '');
      setJmeterJavaHome(s.jmeterJavaHome ?? '');
      setPenpotEnabled(s.penpotEnabled === true);
      setPenpotUrl(s.penpotUrl || 'http://10.200.26.183:9001/');
      setPenpotKeySet(s.penpotMcpKeySet === true);
      setTlsExceptions(Array.isArray(s.tlsExceptions) ? s.tlsExceptions : []);
      void fetchPenpotStatus().then((st) => {
        if (!st.testedAt) return;
        setPenpotTest({
          ok: st.serviceOk !== false,
          toolCount: st.toolCount,
          tools: st.tools,
          sessionConnected: st.sessionConnected,
          error: st.error || undefined,
          sessionError: st.sessionError || undefined,
          warning: st.warning || undefined,
        });
      }).catch(() => { /* ignore */ });
      setModelMaxConc(String(s.modelMaxConcurrency ?? 4));
      setModelPerConc(String(s.modelPerModelConcurrency ?? 2));
      setOcStatus(oc);
      void fetchSbotReportStatus().then(setSbotStatus).catch(() => { /* ignore */ });
    } catch (e) {
      onToast(String(e));
    }
  }

  async function checkJmeterNow() {
    if (jmeterBusy) return;
    setJmeterBusy(true);
    try {
      const r = await checkJmeterConfig(jmeterPath.trim(), jmeterJavaHome.trim());
      setJmeterCheck(r);
      onToast(r.ok ? `JMeter 可用：${r.version ?? ''}` : `JMeter 检测失败：${r.error ?? ''}`);
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      setJmeterCheck({ ok: false, error: msg });
      onToast(msg);
    } finally {
      setJmeterBusy(false);
    }
  }

  async function saveJmeter() {
    if (jmeterBusy) return;
    setJmeterBusy(true);
    try {
      await patchSettings({
        jmeterEnabled,
        jmeterPath: jmeterPath.trim(),
        jmeterJavaHome: jmeterJavaHome.trim(),
      });
      onToast(
        jmeterEnabled
          ? (jmeterPath.trim() ? '已保存 JMeter MCP 配置，执行引擎正在重启' : '已保存，但还没有填写 JMeter 地址')
          : '已关闭 JMeter MCP',
      );
      if (jmeterEnabled && jmeterPath.trim()) {
        const r = await checkJmeterConfig(jmeterPath.trim(), jmeterJavaHome.trim()).catch(() => null);
        if (r) setJmeterCheck(r);
      }
    } catch (e) {
      onToast(String(e));
    } finally {
      setJmeterBusy(false);
    }
  }

  /** 识别 Penpot 复制的完整 MCP 链接（/mcp/stream?userToken=...），拆成地址和 Key */
  function parsePenpotPasted(raw: string): { url: string; key: string } | null {
    const s = raw.trim();
    if (!s || !/\/mcp\/stream(?:\?|#|$)/i.test(s)) return null;
    try {
      const u = new URL(/^https?:\/\//i.test(s) ? s : `http://${s}`);
      const token = u.searchParams.get('userToken') ?? '';
      u.searchParams.delete('userToken');
      u.hash = '';
      if (/\/mcp\/stream\/?$/i.test(u.pathname)) u.pathname = u.pathname.replace(/\/mcp\/stream\/?$/i, '') || '/';
      let base = u.toString();
      if (!base.endsWith('/')) base += '/';
      return { url: base, key: token };
    } catch {
      return null;
    }
  }

  function onPenpotKeyInput(raw: string) {
    const parsed = parsePenpotPasted(raw);
    if (parsed) {
      setPenpotUrl(parsed.url);
      setPenpotKey(parsed.key);
    } else {
      setPenpotKey(raw);
    }
  }

  function onPenpotUrlInput(raw: string) {
    const parsed = parsePenpotPasted(raw);
    if (parsed) {
      setPenpotUrl(parsed.url);
      setPenpotKey(parsed.key);
    } else {
      setPenpotUrl(raw);
    }
  }

  function stopPenpotPolling(updateState = true) {
    if (penpotPollRef.current !== null) {
      window.clearInterval(penpotPollRef.current);
      penpotPollRef.current = null;
    }
    penpotPollBusyRef.current = false;
    if (updateState) setPenpotWaiting(false);
  }

  function startPenpotPolling(url: string) {
    stopPenpotPolling(false);
    penpotPollUrlRef.current = url;
    penpotPollDeadlineRef.current = Date.now() + 120_000;
    setPenpotWaiting(true);
    const tick = async () => {
      if (penpotPollBusyRef.current) return;
      if (Date.now() > penpotPollDeadlineRef.current) {
        stopPenpotPolling(true);
        setPenpotTest((prev) => prev ? { ...prev, warning: '等待超时：请确认已在 Penpot 点击 MCP → Connect，然后点「立即检测」重试。' } : prev);
        return;
      }
      penpotPollBusyRef.current = true;
      try {
        const r = await testPenpotConfig(url, '');
        if (r.ok && r.sessionConnected === true) {
          setPenpotTest(r);
          stopPenpotPolling(true);
          onToast('Penpot 设计文件已连接，可以开始设计 / 评审了');
        } else if (!r.ok) {
          setPenpotTest(r);
          stopPenpotPolling(true);
          onToast(`Penpot MCP 测试失败：${r.error || '未知错误'}`);
        } else {
          setPenpotTest(r);
        }
      } catch {
        /* 网络抖动时保留等待，下一次轮询继续 */
      } finally {
        penpotPollBusyRef.current = false;
      }
    };
    penpotPollRef.current = window.setInterval(() => { void tick(); }, 2500);
  }

  async function retryPenpotNow() {
    if (penpotBusy) return;
    setPenpotBusy(true);
    try {
      const url = penpotPollUrlRef.current || penpotUrl.trim() || 'http://10.200.26.183:9001/';
      const r = await testPenpotConfig(url, '');
      setPenpotTest(r);
      if (r.ok && r.sessionConnected === true) {
        stopPenpotPolling(true);
        onToast('Penpot 设计文件已连接，可以开始设计 / 评审了');
      } else if (!r.ok) {
        stopPenpotPolling(true);
        onToast(`Penpot MCP 测试失败：${r.error || '未知错误'}`);
      }
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    } finally {
      setPenpotBusy(false);
    }
  }

  function openPenpotSite() {
    const target = penpotUrl.trim() || 'http://10.200.26.183:9001/';
    const sbot = (window as unknown as { sbot?: any }).sbot;
    try {
      if (sbot?.openExternal) {
        const ret = sbot.openExternal(target);
        if (ret && typeof ret.catch === 'function') ret.catch(() => window.open(target, '_blank', 'noopener,noreferrer'));
        return;
      }
    } catch { /* fallback below */ }
    window.open(target, '_blank', 'noopener,noreferrer');
  }

  useEffect(() => () => {
    if (penpotPollRef.current !== null) window.clearInterval(penpotPollRef.current);
  }, []);

  function normalizeTlsOrigin(raw: string): string {
    let s = raw.trim();
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
    try {
      const u = new URL(s);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      return u.origin;
    } catch {
      return '';
    }
  }

  async function saveTlsList(next: TlsException[], okMsg: string) {
    if (tlsBusy) return;
    setTlsBusy(true);
    try {
      const saved = await patchSettings({ tlsExceptions: next });
      setTlsExceptions(Array.isArray(saved.tlsExceptions) ? saved.tlsExceptions : next);
      onToast(okMsg);
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    } finally {
      setTlsBusy(false);
    }
  }

  async function addTlsException() {
    const origin = normalizeTlsOrigin(tlsOriginInput);
    if (!origin) {
      onToast('请输入正确的站点地址，例如 https://10.200.26.183:9443');
      return;
    }
    if (tlsExceptions.some((x) => x.origin === origin)) {
      onToast('该站点已在受信列表中');
      return;
    }
    if (tlsModeInput === 'ca' && !tlsCaInput.trim()) {
      onToast('选择自定义 CA 时请粘贴 PEM 格式证书');
      return;
    }
    const item: TlsException = {
      id: `tls_${Date.now().toString(36)}`,
      origin,
      mode: tlsModeInput,
      ca: tlsModeInput === 'ca' ? tlsCaInput.trim() : '',
    };
    await saveTlsList([...tlsExceptions, item], `已添加 HTTPS 受信站点：${origin}`);
    setTlsOriginInput('');
    setTlsCaInput('');
  }

  async function removeTlsException(id: string) {
    await saveTlsList(tlsExceptions.filter((x) => x.id !== id), '已移除 HTTPS 受信站点');
  }

  async function savePenpot(testAfter = false) {
    if (penpotBusy) return;
    const key = penpotKey.trim();
    if (penpotEnabled && !penpotKeySet && !key) {
      onToast('请先粘贴 Penpot MCP 链接或填写 MCP Key');
      return;
    }
    setPenpotBusy(true);
    stopPenpotPolling(true);
    try {
      const patch: Partial<AppSettingsData> = {
        penpotEnabled,
        penpotUrl: penpotUrl.trim() || 'http://10.200.26.183:9001/',
      };
      if (key) patch.penpotMcpKey = key;
      const saved = await patchSettings(patch);
      setPenpotKey('');
      setPenpotKeySet(saved.penpotMcpKeySet === true);
      setPenpotUrl(saved.penpotUrl || 'http://10.200.26.183:9001/');
      if (!testAfter) {
        onToast(penpotEnabled ? '已保存 Penpot MCP 配置，执行引擎正在重启' : '已关闭 Penpot MCP');
        return;
      }
      const testUrl = saved.penpotUrl || penpotUrl.trim();
      const r = await testPenpotConfig(testUrl, key);
      setPenpotTest(r);
      if (r.ok && r.sessionConnected === false && penpotEnabled) {
        startPenpotPolling(testUrl);
        onToast(`MCP 服务已连接（${r.toolCount} 个工具），正在等待你在 Penpot 里点击 MCP → Connect…`);
      } else if (r.ok && r.sessionConnected === true) {
        onToast(`Penpot MCP 连接成功：服务和设计文件会话均已连接（${r.toolCount} 个工具）`);
      } else if (r.ok) {
        onToast(`Penpot MCP 服务连接成功：发现 ${r.toolCount} 个工具`);
      } else {
        onToast(`Penpot MCP 测试失败：${r.error || '未知错误'}`);
      }
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      setPenpotTest({ ok: false, error: msg });
      onToast(msg);
    } finally {
      setPenpotBusy(false);
    }
  }

  /** 轮询 Office 安装进度，直到跑完 */
  async function trackOfficeInstall() {
    for (let i = 0; i < 900; i++) {
      const st = await fetchOfficeInstallState().catch(() => null);
      if (st) setOfficeInstall(st);
      if (!st || !st.running) break;
      await new Promise((r) => setTimeout(r, 800));
    }
    const s = await fetchOfficeStatus().catch(() => null);
    if (s) setOffice(s);
  }

  async function trackBrowserKit() {
    for (let i = 0; i < 1200; i++) {
      const st = await fetchBrowserKitInstallState().catch(() => null);
      if (st) setBrowserKitInstall(st);
      if (!st || !st.running) break;
      await new Promise((r) => setTimeout(r, 600));
    }
    const s = await fetchBrowserKitStatus().catch(() => null);
    if (s) setBrowserKit(s);
    const info = await fetchBrowserInfo().catch(() => null);
    if (info) setBrowserInfo(info);
  }

  async function installKit() {
    setKitBusy(true);
    try {
      const r = await installBrowserKit();
      if (r.status) setBrowserKit(r.status);
      if (r.install) setBrowserKitInstall(r.install);
      await trackBrowserKit();
      setBrowserEnabled(true);
      onToast('浏览器插件已加载（执行引擎正在重启）');
    } catch (e) {
      onToast(String((e as Error).message ?? e));
      void fetchBrowserKitStatus().then(setBrowserKit).catch(() => { /* ignore */ });
    } finally {
      setKitBusy(false);
    }
  }

  async function copyText(text?: string) {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      onToast('路径已复制');
    } catch {
      onToast('复制失败，请手动选中复制');
    }
  }

  /** 自动扫描常见安装位置（也可以扫描输入框里的目录） */
  async function scanOpencode() {
    setOcScanBusy(true);
    try {
      const r = await detectOpencode(ocBin.trim() || undefined);
      setOcCandidates(r.candidates);
      setOcStatus(r.status);
      if (!r.candidates.length) onToast(r.error ?? '没找到执行引擎');
      else onToast(`找到 ${r.candidates.length} 个可用的执行引擎`);
    } catch (e) {
      onToast(String(e));
    } finally {
      setOcScanBusy(false);
    }
  }

  /** 保存手动指定的目录/可执行文件并立即检测 */
  async function useOpencodePath(path: string) {
    setOcScanBusy(true);
    try {
      const r = await detectOpencode(path, true);
      setOcStatus(r.status);
      if (r.ok) {
        setOcBin(path);
        setOcCandidates(r.candidates);
        onToast(`已使用执行引擎 ${r.status.version ?? ''}`.trim());
      } else {
        onToast(r.error ?? '还是没找到，请检查路径');
      }
    } catch (e) {
      onToast(String(e));
    } finally {
      setOcScanBusy(false);
    }
  }

  async function loadKb(showToast = false) {
    setKbBusy(true);
    try {
      const st = await fetchKbStatus();
      setKbStatus(st);
      if (!st.configured) {
        setKbs([]);
        return;
      }
      try {
        const ds = await fetchKbDatasets();
        setKbs(ds);
      } catch (e) {
        setKbs([]);
        setKbStatus({ ...st, ok: false, error: String((e as Error).message ?? e) });
      }
      if (showToast) onToast(st.ok ? `RAGFlow 连接正常 · ${st.datasets ?? 0} 个数据集` : (st.error ?? 'RAGFlow 连接失败'));
    } catch (e) {
      setKbStatus({ ok: false, configured: true, baseUrl: rfUrl, error: String((e as Error).message ?? e) });
    } finally {
      setKbBusy(false);
    }
  }

  async function openDocs(kb: KbDataset) {
    setDocKb(kb);
    setDocs([]);
    await refreshDocs(kb.id);
  }

  async function createKb() {
    const name = newKbName.trim();
    if (!name) return;
    setKbCreateBusy(true);
    try {
      await createKbDataset(name);
      setNewKbName('');
      await loadKb(true);
      onKbChanged?.();
      onToast(`已新建知识库「${name}」`);
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    } finally {
      setKbCreateBusy(false);
    }
  }

  function confirmDeleteKb(kb: KbDataset) {
    onConfirm({
      title: '删除知识库',
      message: `确定删除「${kb.name}」？RAGFlow 里的数据集和其中的文档都会一起删除，不可恢复。`,
      danger: true,
      onConfirm: () => {
        void (async () => {
          try {
            await deleteKbDataset(kb.id);
            const keep = kbs.filter((x) => x.enabled && x.id !== kb.id).map((x) => x.id);
            await saveEnabledKbs(keep);
            await loadKb(true);
            onKbChanged?.();
            onToast(`已删除知识库「${kb.name}」`);
          } catch (e) {
            onToast(String((e as Error).message ?? e));
          }
        })();
      },
    });
  }

  async function refreshDocs(datasetId: string) {
    setDocsBusy(true);
    try {
      setDocs(await fetchRagflowDocuments(datasetId));
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    } finally {
      setDocsBusy(false);
    }
  }

  async function uploadDocs(files: FileList | null) {
    if (!docKb || !files || !files.length) return;
    setDocBusy(true);
    try {
      const r = await uploadRagflowDocuments(docKb.id, Array.from(files));
      onToast(r.parsed ? `已上传 ${r.uploaded.length} 个文件，已开始解析` : `已上传 ${r.uploaded.length} 个文件`);
      await refreshDocs(docKb.id);
      void loadKb(false);
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    } finally {
      setDocBusy(false);
      if (docFileRef.current) docFileRef.current.value = '';
    }
  }

  async function removeDoc(doc: RagflowDocument) {
    if (!docKb) return;
    if (!window.confirm(`删除「${doc.name}」？删除后不可恢复。`)) return;
    setDocBusy(true);
    try {
      await deleteRagflowDocuments(docKb.id, [doc.id]);
      onToast('已删除');
      await refreshDocs(docKb.id);
      void loadKb(false);
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    } finally {
      setDocBusy(false);
    }
  }

  async function openChunks(doc: RagflowDocument) {
    setChunkDoc(doc);
    setChunks([]);
    setEditingChunk(null);
    await refreshChunks(doc.id);
  }

  async function refreshChunks(documentId: string) {
    if (!docKb) return;
    setChunksBusy(true);
    try {
      setChunks(await fetchRagflowChunks(docKb.id, documentId));
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    } finally {
      setChunksBusy(false);
    }
  }

  function startEditChunk(c: RagflowChunk) {
    setEditingChunk(c);
    setEditContent(c.content);
    setEditKeywords(c.keywords.join('，'));
  }

  async function saveChunk() {
    if (!docKb || !chunkDoc || !editingChunk) return;
    const content = editContent.trim();
    if (!content) {
      onToast('分块内容不能为空');
      return;
    }
    setChunkBusy(true);
    try {
      await updateRagflowChunk(docKb.id, chunkDoc.id, editingChunk.id, {
        content,
        keywords: editKeywords.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
      });
      onToast('分块已保存');
      setEditingChunk(null);
      await refreshChunks(chunkDoc.id);
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    } finally {
      setChunkBusy(false);
    }
  }

  // 有文件还在解析时，每 3 秒自动刷新一次状态
  useEffect(() => {
    if (!docKb) return;
    if (!docs.some((d) => d.status === 0 || d.status === 1)) return;
    const timer = window.setInterval(() => {
      void refreshDocs(docKb.id);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [docKb, docs]);

  useEffect(() => {
    // 单独取，不跟 opencode 状态绑定（检测引擎可能要等引擎启动，别拖慢 Office 卡片）
    void fetchOfficeStatus().then(setOffice).catch(() => { /* ignore */ });
    void fetchOfficeInstallState()
      .then((st) => {
        if (!st) return;
        setOfficeInstall(st);
        if (st.running) void trackOfficeInstall();
      })
      .catch(() => { /* ignore */ });
    void fetchBrowserKitStatus().then(setBrowserKit).catch(() => { /* ignore */ });
    void fetchBrowserKitInstallState()
      .then((st) => {
        if (!st) return;
        setBrowserKitInstall(st);
        if (st.running) void trackBrowserKit();
      })
      .catch(() => { /* ignore */ });
  }, []);

  async function loadSfStatus() {
    try { setSfStatus(await fetchSeafileStatus()); } catch { /* ignore */ }
  }

  async function loadSfRepos(showMsg = false) {
    setSfReposBusy(true);
    try {
      const list = await fetchSeafileRepos();
      setSfRepos(list);
      if (showMsg) onToast(list.length ? `已加载 ${list.length} 个 Seafile 资料库` : '该账号下没有可见资料库');
    } catch (e) {
      if (showMsg) onToast(String((e as Error)?.message ?? e));
    } finally {
      setSfReposBusy(false);
    }
  }

  function openSfUnlock(keys: string[]) {
    setSfUnlockKeys([...new Set(keys.filter(Boolean))]);
    setSfUnlockPassword('');
    setSfUnlockResults([]);
    setSfUnlockError('');
    setSfUnlockOpen(true);
  }

  function closeSfUnlock() {
    if (sfUnlockBusy) return;
    setSfUnlockOpen(false);
    setSfUnlockPassword('');
    setSfUnlockResults([]);
    setSfUnlockError('');
  }

  async function submitSfUnlock() {
    if (sfUnlockBusy) return;
    if (!sfUnlockKeys.length) { setSfUnlockError('请至少勾选一个待解锁文件'); return; }
    if (!sfUnlockPassword) { setSfUnlockError('请输入文件打开密码'); return; }
    setSfUnlockBusy(true);
    setSfUnlockError('');
    setSfUnlockResults([]);
    try {
      const r = await unlockSeafileFiles(sfUnlockKeys, sfUnlockPassword);
      setSfUnlockResults(r.results);
      setSfStatus(r.status);
      const okCount = r.results.filter((x) => x.ok).length;
      const failCount = r.results.length - okCount;
      setSfUnlockKeys(r.results.filter((x) => !x.ok).map((x) => x.key));
      onToast(okCount ? `已解除 ${okCount} 个文件的密码${failCount ? `，${failCount} 个失败` : ''}` : '没有文件解除成功，请查看失败原因');
      if (okCount > 0) setSfUnlockPassword('');
      void loadSfStatus();
    } catch (e) {
      setSfUnlockError(String((e as Error)?.message ?? e));
    } finally {
      setSfUnlockBusy(false);
    }
  }

  async function dismissSfLocked(keys: string[]) {
    if (!keys.length || sfDismissBusy) return;
    setSfDismissBusy(true);
    try {
      const r = await dismissSeafileLockedFiles(keys);
      setSfStatus(r.status);
      setSfUnlockKeys((prev) => prev.filter((k) => !keys.includes(k)));
      onToast(r.removed > 0 ? `已从待解除密码列表删除 ${r.removed} 个文件，不会解密上传` : '待解除密码列表已更新');
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
      void loadSfStatus();
    } finally {
      setSfDismissBusy(false);
    }
  }

  function requestDismissSfLocked(keys: string[], label?: string) {
    if (!keys.length) return;
    const target = label ? `「${label}」` : `${keys.length} 个文件`;
    onConfirm({
      title: '删除待解除密码文件',
      message: `从待解除密码列表删除${target}？删除后不会解除密码，也不会解密上传到 RAGFlow，Seafile 中的原文件不会被修改。文件内容未变化时后续同步不再提示；文件更新后会重新检测。`,
      danger: true,
      onConfirm: () => { void dismissSfLocked(keys); },
    });
  }

  function saveSeafileSettings() {
    return patchSettings({
      seafileUrl: sfUrl.trim(),
      seafileUsername: sfUser.trim(),
      seafilePassword: sfPass,
      seafileMappings: sfMappings.filter((m) => m.repo.trim() && m.dataset.trim()),
      seafileSyncEnabled: sfEnabled,
      seafileSyncMinutes: Math.max(1, Math.round(Number(sfMinutes) || 30)),
      seafileIncludeExts: sfExts,
      seafileMaxFileMb: Math.max(1, Math.round(Number(sfMaxMb) || 100)),
      seafileDedupByHash: sfDedup,
    });
  }

  useEffect(() => {
    void refresh();
    void loadRuntime();
    void loadKb();
    void loadImportables();
    void fetchMattermostStatus().then(setMmStatus).catch(() => setMmStatus({ configured: false, ok: false }));
    void loadMmChannels();
    void loadSfStatus();
    const sfTimer = window.setInterval(() => { void loadSfStatus(); }, 5000);
    return () => window.clearInterval(sfTimer);
  }, []);

  /* 按关键词过滤配置卡片；卡片内容会随设置变化，所以每次输入都重新算一遍 */
  useEffect(() => {
    const pane = settingsPaneRef.current;
    if (!pane) return;
    const q = settingQuery.trim().toLowerCase();
    let visible = 0;
    for (const card of pane.querySelectorAll<HTMLElement>('.set-card')) {
      const text = (card.textContent ?? '').toLowerCase();
      const hit = !q || text.includes(q);
      card.style.display = hit ? '' : 'none';
      if (hit) visible += 1;
    }
    const empty = pane.querySelector<HTMLElement>('[data-settings-empty]');
    if (empty) empty.style.display = q && visible === 0 ? '' : 'none';
  }, [settingQuery]);

  async function fetchModelIdList() {
    if (!form) return;
    if (!form.baseUrl.trim() || !form.apiKey.trim()) {
      onToast('先填 Base URL 和 API Key');
      return;
    }
    setModelIdBusy(true);
    setModelIdOptions(null);
    try {
      const ids = await fetchModelIds(form.baseUrl.trim(), form.apiKey.trim());
      if (!ids.length) {
        onToast('没有读到模型，检查 Key 或 Base URL');
        return;
      }
      setModelIdOptions(ids);
      // 关键：下拉框渲染后视觉上会显示第一项，但 form.model 还是空的。
      // 不自动补上，用户不动下拉直接保存就会提示「模型 ID 不能为空」。
      setForm((f) => (f && (!f.model || !ids.includes(f.model)) ? { ...f, model: ids[0] } : f));
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    } finally {
      setModelIdBusy(false);
    }
  }

  async function saveModel() {
    if (!form || busy) return;
    const missing = [
      !form.name.trim() ? '显示名称' : '',
      !form.model.trim() ? '模型 ID' : '',
      !form.baseUrl.trim() ? 'Base URL' : '',
    ].filter(Boolean);
    if (missing.length) {
      onToast(`请填写：${missing.join('、')}`);
      return;
    }
    setBusy(true);
    try {
      if (form.id) {
        await updateModel(form.id, {
          name: form.name.trim(),
          model: form.model.trim(),
          baseUrl: form.baseUrl.trim(),
          apiKey: form.apiKey.trim() || undefined,
          tools: form.tools,
          stream: form.stream,
        });
      } else {
        await createModel({
          name: form.name.trim(),
          model: form.model.trim(),
          baseUrl: form.baseUrl.trim(),
          apiKey: form.apiKey.trim(),
          tools: form.tools,
          stream: form.stream,
        });
      }
      setForm(null);
      await refresh();
      onSaved();
      onToast('模型已保存');
    } catch (e) {
      onToast(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function runTest(m: ModelInfo) {
    if (m.baseUrl === 'opencode://') {
      setTestMsg((s) => ({ ...s, [m.id]: '走执行引擎，无需测试' }));
      return;
    }
    setTestMsg((s) => ({ ...s, [m.id]: '测试中…' }));
    const r = await testModel(m.id);
    setTestMsg((s) => ({ ...s, [m.id]: r.ok ? `连接成功 · ${r.ms}ms` : `失败：${r.error ?? r.status}` }));
  }

  const penpotState = (() => {
    if (!penpotEnabled) return { text: '● 未启用', ok: false, title: '尚未启用 Penpot MCP' };
    if (!penpotKeySet) return { text: '● 待填 Key', ok: false, title: '请粘贴 Penpot MCP 链接或填写 MCP Key' };
    if (penpotWaiting) return { text: '● 等待文件连接', ok: false, title: 'MCP 服务已连接，正在等待在 Penpot 里点击 MCP → Connect' };
    if (penpotTest?.ok && penpotTest.sessionConnected === true) return { text: '● 已连接', ok: true, title: 'MCP 服务和 Penpot 设计文件会话均已连接' };
    if (penpotTest?.ok && penpotTest.sessionConnected === false) return { text: '● 等待文件连接', ok: false, title: 'MCP 服务已连接，但设计文件尚未连接' };
    if (penpotTest && !penpotTest.ok) return { text: '● 连接异常', ok: false, title: penpotTest.error || 'Penpot MCP 测试失败' };
    if (penpotTest?.ok) return { text: '● 服务已连接', ok: true, title: 'MCP 服务已连接' };
    return { text: '● 已启用', ok: false, title: '已配置，尚未测试连接' };
  })();

  /** 现在只保留本地模式 */
  const isRemote = false;

  return (
    <AntdThemeProvider>
    <div className="page settings" ref={settingsPaneRef}>
      <div className="page-head">
        <div><h2>设置</h2><p>本地模式，配置存在本机数据库里。</p></div>
        <label className="settings-search">
          <span aria-hidden="true">🔍</span>
          <Input
            className="input"
            value={settingQuery}
            onChange={(e) => setSettingQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') setSettingQuery(''); }}
            placeholder="搜索设置项，如：RAGFlow、服务器、Office"
            aria-label="搜索设置项"
          />
          {settingQuery && (
            <Button className="settings-search-clear" onClick={() => setSettingQuery('')} title="清空">✕</Button>
          )}
        </label>
      </div>

      <div className="settings-inline-grid">
        <div className="set-card">
          <div className="card-head">
            <div>
              <h3>软件更新</h3>
              <p className="sub" style={{ marginBottom: 0 }}>
                {appVersion ? `当前版本 v${appVersion}` : '当前版本未知'}
                {updateInfo?.latest ? ` · 最新 v${updateInfo.latest}${updateInfo.hasUpdate ? '（有新版本）' : ''}` : ''}
              </p>
            </div>
            <Button type="primary" className="btn primary" disabled={updateBusy} onClick={() => void checkUpdate()}>
              {updateBusy ? '检查中…' : '检查更新'}
            </Button>
          </div>
          {updateInfo?.hasUpdate && (
            <p className="sub" style={{ margin: '8px 0 0' }}>
              {updateInfo.belowMin
                ? `当前版本已低于最低支持版本 v${updateInfo.minVersion}，请尽快升级；启动和定时检查也会弹出升级提示。`
                : '有新版本时，右上角会出现醒目入口并自动弹出提示，点开即可查看更新内容并下载安装。'}
            </p>
          )}
          {updateInfo?.error && (
            <p className="sub" style={{ margin: '8px 0 0', color: 'var(--warn)' }}>{updateInfo.error}</p>
          )}
        </div>

        <div className="set-card">
          <div className="card-head">
            <div>
              <h3>开机自启</h3>
              <p className="sub" style={{ marginBottom: 0 }}>
                登录系统后自动启动 S-BOT 并直接显示首页；关闭窗口不会退出程序（最小化到系统托盘）。
              </p>
            </div>
            <Button type="primary"
              className={`btn ${autoLaunch?.enabled ? 'primary' : ''}`}
              disabled={autoLaunchBusy || autoLaunch == null || autoLaunch.supported === false}
              onClick={() => void toggleAutoLaunch()}
            >
              {autoLaunchBusy ? '设置中…' : autoLaunch == null ? '读取中…' : autoLaunch.enabled ? '已开启' : '已关闭'}
            </Button>
          </div>
          {autoLaunch && autoLaunch.supported === false && (
            <p className="sub" style={{ margin: '8px 0 0' }}>
              {autoLaunch.dev ? '当前为开发模式，开机自启需在安装版 S-BOT 中设置。' : (autoLaunch.error || '当前系统不支持开机自启。')}
            </p>
          )}
          {autoLaunch?.error && autoLaunch.supported !== false && (
            <p className="sub" style={{ margin: '8px 0 0', color: 'var(--warn)' }}>{autoLaunch.error}</p>
          )}
        </div>
      </div>

      <div className="set-card settings-appearance-card">
        <h3>外观</h3>
        <p className="sub">选择界面配色，跟随系统会随操作系统的亮/暗模式自动切换。</p>
        <div className="theme-options">
          {([
            ['dark', '暗色', '深色界面，默认'],
            ['light', '亮色', '浅色界面，适合白天'],
            ['system', '跟随系统', '随操作系统切换'],
          ] as const).map(([key, label, hint]) => (
            <Button
              key={key}
              className={`theme-opt ${theme === key ? 'on' : ''}`}
              onClick={() => {
                setThemeMode(key);
                setTheme(key);
                onToast(`已切换为${label}`);
              }}
            >
              <span className={`theme-swatch ${key}`} />
              <span className="theme-meta"><b>{label}</b><em>{hint}</em></span>
              {theme === key && <span className="theme-tick">✓</span>}
            </Button>
          ))}
        </div>
      </div>

      <div className="set-card">
        <div className="card-head">
          <div>
            <h3>模型服务</h3>
            <p className="sub" style={{ marginBottom: 0 }}>只有这里添加的模型，才会出现在智能体和聊天的选择里。</p>
          </div>
          <div style={{ display: 'flex', gap: 8, flex: '0 0 auto' }}>
            <Button
              className="btn"
              title="把所有模型写进执行引擎配置"
              onClick={async () => {
                try {
                  const r = await syncModelsToOpencode();
                  onToast(`已同步 ${r.count} 个模型到执行引擎`);
                } catch (e) {
                  onToast(String(e));
                }
              }}
            >
              同步到执行引擎
            </Button>
            <Button
              className="btn"
              onClick={async () => {
                try {
                  const list = await fetchImportableModels();
                  setImportables(list);
                  setImportPicked(new Set(list.map((m) => `${m.provider}/${m.model}`)));
                  setImportOpen(true);
                  if (!list.length) onToast('没读到本机执行引擎的自定义模型');
                } catch (e) {
                  onToast(String(e));
                }
              }}
            >
              从执行引擎导入
            </Button>
            <Button
              className="btn"
              onClick={async () => {
                setOcModelsOpen(true);
                setOcModels([]);
                setOcPicked(new Set());
                await loadOpencodeModels();
              }}
            >
              内置模型
            </Button>
            <Button type="primary" className="btn primary" data-tour="settings-add-model" onClick={() => { setModelIdOptions(null); setForm({ ...EMPTY_MODEL }); }}>+ 添加模型</Button>
          </div>
        </div>
        <div className="model-list">
          {models.map((m) => (
            <div key={m.id} className="model-row">
              <div className="model-meta">
                <div className="model-name">
                  {m.name}
                  {m.isDefault && <span className="def">默认</span>}
                </div>
                <div className="model-sub">{m.model} · {m.baseUrl === 'opencode://' ? '执行引擎' : m.baseUrl}</div>
              </div>
              <div className="model-tags">
                {m.baseUrl === 'opencode://' && <span className="mtag free">执行引擎</span>}
                {m.tools && <span className="mtag">tools</span>}
                {m.stream && <span className="mtag">stream</span>}
                {m.baseUrl !== 'opencode://' && !m.apiKey && <span className="mtag warn">no-key</span>}
              </div>
              <span className="test-inline">{testMsg[m.id] ?? ''}</span>
              <Button size="small" className="mini" title="测试" onClick={() => void runTest(m)}>◌</Button>
              <Button size="small" className={`mini${m.isDefault ? ' star-on' : ''}`} title={m.isDefault ? '当前默认' : '设为默认'} onClick={async () => { if (m.isDefault) return; await setDefaultModel(m.id); await refresh(); onSaved(); onToast('已设为默认'); }}>★</Button>
              <Button size="small" className="mini" title="编辑" onClick={() => { setModelIdOptions(null); setForm({ ...m, apiKey: '' }); }}>✎</Button>
              <Button danger size="small" className="mini danger" title="删除" onClick={() => onConfirm({ title: '删除模型', message: `删除模型「${m.name}」？`, danger: true, onConfirm: () => { void (async () => { await deleteModel(m.id); await refresh(); onSaved(); onToast('模型已删除'); })(); } })}>×</Button>
            </div>
          ))}
        </div>

        <div className="model-sched-box">
          <div className="model-sched-head">
            <div>
              <b>并发与路由</b>
              <span>主对话、辅助调用和执行引擎统一排队；按全局/单模型并发上限调度。</span>
            </div>
            <span className={`model-sched-chip${modelSchedStatus && modelSchedStatus.queued > 0 ? ' warn' : ''}`}>
              {modelSchedStatus ? `运行中 ${modelSchedStatus.running} · 排队 ${modelSchedStatus.queued}` : '状态读取中…'}
            </span>
          </div>
          <div className="model-sched-form">
            <label className="field">
              <span>全局最大并发（1-32）</span>
              <Input
                className="input"
                type="number"
                min={1}
                max={32}
                value={modelMaxConc}
                onChange={(e) => setModelMaxConc(e.target.value)}
              />
            </label>
            <label className="field">
              <span>单模型最大并发（1-16）</span>
              <Input
                className="input"
                type="number"
                min={1}
                max={16}
                value={modelPerConc}
                onChange={(e) => setModelPerConc(e.target.value)}
              />
            </label>
            <Button type="primary" className="btn primary" disabled={modelSchedBusy} onClick={() => void saveModelScheduler()}>
              {modelSchedBusy ? '保存中…' : '保存并发设置'}
            </Button>
            <Button className="btn" onClick={() => void refreshSchedulerStatus(true)}>刷新状态</Button>
          </div>
          <div className="model-sched-info">
            <div className="model-sched-route">
              <span>当前路由</span>
              {modelSchedStatus?.lastRoute ? (
                <>
                  <b>{modelSchedStatus.lastRoute.agentName || '系统'} → {modelSchedStatus.lastRoute.modelName || modelSchedStatus.lastRoute.modelId}</b>
                  <em title={modelSchedStatus.lastRoute.reason}>{modelSchedStatus.lastRoute.reason}</em>
                </>
              ) : (
                <b>暂无路由记录</b>
              )}
            </div>
            {modelSchedStatus && modelSchedStatus.cooling.length > 0 && (
              <div className="model-sched-cooling">
                <span>冷却中</span>
                {modelSchedStatus.cooling.map((c) => (
                  <em key={c.modelId}>{c.modelName}（剩 {Math.max(1, Math.ceil(c.remainingMs / 60000))} 分钟）</em>
                ))}
              </div>
            )}
            {modelSchedStatus && (modelSchedStatus.active.length > 0 || modelSchedStatus.waiting.length > 0) && (
              <div className="model-sched-lines">
                {modelSchedStatus.active.slice(0, 4).map((t) => (
                  <span key={t.id} className="msl active">运行：{t.modelName} · {t.kind}{t.label ? ` · ${t.label}` : ''}</span>
                ))}
                {modelSchedStatus.waiting.slice(0, 4).map((w) => (
                  <span key={w.id} className="msl wait">排队：{w.modelName} · {w.label || w.kind}（{Math.max(1, Math.round(w.waitedMs / 1000))}s）</span>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="oc-models">
          <div className="oc-models-head">
            <div>
              <b>执行引擎里的模型</b>
              <span>读自本机执行引擎配置；导入后所有智能体都能复用。</span>
            </div>
            <div className="oc-models-actions">
              <Button size="small" className="mini" title="重新读取" onClick={() => void loadImportables(true)}>刷新</Button>
              <Button size="small"
                className="mini"
                disabled={!importables.some((m) => m.baseUrl)}
                onClick={() => void importModels(importables.filter((m) => m.baseUrl))}
              >
                全部导入
              </Button>
            </div>
          </div>
          {importables.length === 0 ? (
            <div className="oc-models-empty">没读到本机执行引擎的自定义模型。你可以直接在上面添加，再点「同步到执行引擎」。</div>
          ) : (
            importables.map((m) => {
              const imported = models.some((x) => x.model === m.model && x.baseUrl === m.baseUrl);
              return (
                <div key={`${m.provider}/${m.model}`} className="oc-model-row">
                  <div className="oc-model-meta">
                    <div className="oc-model-name">{m.name}{m.isDefault ? <span className="def">默认</span> : null}</div>
                    <div className="model-sub">{m.providerName} · {m.model} · {m.baseUrl || '未填 Base URL'}</div>
                  </div>
                  {imported
                    ? <span className="oc-model-ok">已在用</span>
                    : (
                      <Button size="small" className="mini" disabled={!m.baseUrl} onClick={() => void importModels([m])}>
                        导入
                      </Button>
                    )}
                </div>
              );
            })
          )}
        </div>
      </div>

      <div className="set-card" data-tour="settings-opencode">
        <div className="card-head">
          <div>
            <h3>执行引擎</h3>
            <p className="sub" style={{ marginBottom: 0 }}>让智能体能读写文件、跑命令。没有它也能聊天，只是没有工具。</p>
          </div>
          <b className={ocStatus?.available ? 'ok-text' : 'warn-text'}>
            {ocStatus?.available
              ? `● 可用 ${ocStatus.version ?? ''}`
              : ocStatus?.incompatibleOs
                ? '● 系统版本过低'
                : ocStatus?.tooLowVersion
                  ? `● 版本太低（${ocStatus.tooLowVersion}）`
                  : '● 未找到'}
          </b>
        </div>

        {!ocStatus?.available && ocStatus?.incompatibleOs && (
          <p className="sub" style={{ margin: '8px 0 0', color: 'var(--warn)' }} title={ocStatus.probeError}>
            当前系统缺少 ConPTY（ClosePseudoConsole）：内置执行引擎需要 <b>Windows 10 1809</b> 或 <b>Windows Server 2019</b> 及以上。
            这台机器上智能体只能用纯模型模式（没有工具）；建议升级系统后再使用执行引擎。
          </p>
        )}

        {!ocStatus?.available && ocStatus?.tooLowVersion && (
          <p className="sub" style={{ margin: '8px 0 0', color: 'var(--warn)' }}>
            检测到执行引擎 <b>{ocStatus.tooLowVersion}</b>，版本太低，至少需要{' '}
            <b>{ocStatus.minVersion ?? '2.0.0'}</b>。请升级执行引擎后重新扫描（旧版本接口不兼容，强行使用会在对话时直接报错）。
          </p>
        )}

        <div className="oc-current">
          <div className="oc-current-main">
            <span>当前使用</span>
            <code title={ocStatus?.bin}>{ocStatus?.bin ?? '还没找到执行引擎，点下面的「自动扫描」'}</code>
          </div>
          {ocStatus?.bin && (
            <Button size="small" className="mini" onClick={() => void copyText(ocStatus.bin)}>复制</Button>
          )}
        </div>

        <label className="field" style={{ marginTop: 12 }}>
          <span>安装目录或执行引擎程序路径（填目录会自动找里面的程序）</span>
          <div className="oc-path-row">
            <Input
              className="input"
              value={ocBin}
              onChange={(e) => setOcBin(e.target.value)}
              placeholder="C:\Users\你\AppData\Local\Programs\ai.opencode.desktop"
            />
            <Button
              className="btn"
              disabled={ocScanBusy || !ocBin.trim()}
              onClick={() => void useOpencodePath(ocBin.trim())}
            >
              使用这个位置
            </Button>
            <Button className="btn" disabled={ocScanBusy} onClick={() => void scanOpencode()}>
              {ocScanBusy ? '检测中…' : '自动扫描'}
            </Button>
          </div>
        </label>

        {ocCandidates.length > 0 && (
          <div className="oc-candidates">
            <div className="oc-candidates-head">找到 {ocCandidates.length} 个执行引擎，点一个直接切换</div>
            {ocCandidates.map((c) => (
              <Button
                key={c.bin}
                className={`oc-candidate ${ocStatus?.bin === c.bin ? 'on' : ''} ${c.tooLow ? 'toolow' : ''}`}
                disabled={c.tooLow}
                onClick={() => void useOpencodePath(c.bin)}
              >
                <b>
                  执行引擎 {c.version}
                  {c.tooLow ? '（版本太低）' : ''}
                </b>
                <code>{c.bin}</code>
                <span>{c.tooLow ? `需 ≥ ${ocStatus?.minVersion ?? '2.0.0'}` : ocStatus?.bin === c.bin ? '使用中' : '使用'}</span>
              </Button>
            ))}
          </div>
        )}

        <div className="oc-dirs">
          <div className="oc-dir-row">
            <span>数据目录</span>
            <code title={ocStatus?.dataDir}>{ocStatus?.dataDir ?? '检测后显示'}</code>
            <Button size="small" className="mini" disabled={!ocStatus?.dataDir} onClick={() => void copyText(ocStatus?.dataDir)}>复制</Button>
          </div>
          <div className="oc-dir-row">
            <span>sidecar 目录</span>
            <code title={ocStatus?.sidecarDir}>{ocStatus?.sidecarDir ?? '检测后显示'}</code>
            <Button size="small" className="mini" disabled={!ocStatus?.sidecarDir} onClick={() => void copyText(ocStatus?.sidecarDir)}>复制</Button>
          </div>
          <div className="settings-actions" style={{ marginTop: 8 }}>
            <Button
              className="btn"
              onClick={async () => {
                try {
                  const r = await openOpencodeDataDir();
                  onToast(r.ok ? '已打开数据目录' : r.error ?? '打开失败');
                } catch (e) {
                  onToast(String(e));
                }
              }}
            >
              打开数据目录
            </Button>
            <Button
              className="btn"
              onClick={async () => {
                setOcStatus(await fetchOpencodeStatus());
                onToast('已重新检测');
              }}
            >
              仅检测
            </Button>
          </div>
        </div>

        <details className="oc-advanced">
          <summary>内网离线包 / 覆盖安装</summary>
          <label className="field" style={{ marginTop: 10 }}>
            <span>离线包地址（zip）</span>
            <Input
              className="input"
              value={ocUrl}
              onChange={(e) => setOcUrl(e.target.value)}
              placeholder="http://10.201.1.19:80/artifactory/installer/opencode/OpenCode.zip"
            />
          </label>
          <div className="settings-actions">
            <Button type="primary"
              className="btn primary"
              disabled={ocBusy}
              onClick={async () => {
                setOcBusy(true);
                try {
                  const r = await installOpencodeRuntime(ocUrl.trim());
                  if (r.ok) {
                    setOcStatus(r.status ?? ocStatus);
                    onToast(`执行引擎 ${r.version ?? ''} 安装完成`);
                  } else {
                    if (r.status) setOcStatus(r.status);
                    onToast(r.error ?? '安装失败，检查离线包地址或手动指定安装目录');
                  }
                } catch (e) {
                  onToast(String(e));
                } finally {
                  setOcBusy(false);
                }
              }}
            >
              {ocBusy ? '安装中…' : '下载并安装'}
            </Button>
          </div>
          <p className="sub" style={{ margin: '8px 0 0' }}>
            安装会解压到上面的 sidecar 目录。内网下载不通时，可以点「从官方源下载」拉取执行引擎，或让管理员把离线包放到上面的地址。
          </p>
        </details>

        <p className="sub" style={{ margin: '10px 0 0' }}>
          没检测到？先装一次执行引擎桌面版，S-BOT 会自动找它自带的 CLI；已经装了但没识别，就把安装目录填到上面
          （例如 <code>C:\Users\你\AppData\Local\Programs\ai.opencode.desktop</code>），点「使用这个位置」。
        </p>
      </div>

      {!isRemote && (
      <div className="set-card">
        <div className="card-head">
          <div>
            <h3>Mattermost</h3>
            <p className="sub" style={{ marginBottom: 0 }}>
              用于「找同事」搜索通讯录，以及「邀请更多」给指定账号发私信。
            </p>
          </div>
          <b className={mmStatus?.ok ? 'ok-text' : 'warn-text'}>
            {mmStatus?.mock
              ? '● 模拟模式'
              : mmStatus?.ok
                ? `● 已连接${mmStatus.via === 'sso' ? '（单点登录）' : ''}${mmStatus.bot ? ` @${mmStatus.bot.username}` : ''}`
                : mmStatus?.configured
                  ? '● 连接失败'
                  : '● 未配置'}
          </b>
        </div>

        <div className="two" style={{ marginTop: 12 }}>
          <label className="field"><span>Mattermost 地址</span>
            <Input
              className="input"
              value={mmUrl}
              onChange={(e) => setMmUrl(e.target.value)}
              placeholder="http://10.201.1.70:8065"
            />
          </label>
          <label className="field"><span>Bot / 系统 Token</span>
            <Input.Password
              className="input"
              value={mmToken}
              onChange={(e) => setMmToken(e.target.value)}
              placeholder="默认留空；需要机器人发消息时填写 Bot Token"
            />
          </label>
        </div>

        <div className="two" style={{ marginTop: 10 }}>
          <label className="field"><span>单点登录 OAuth Client ID</span>
            <Input
              className="input"
              value={mmClientId}
              onChange={(e) => setMmClientId(e.target.value)}
              placeholder="u6xiq5wikjgcifsi9smbkoac6o"
            />
          </label>
          <label className="field"><span>单点登录 OAuth Client Secret</span>
            <Input.Password
              className="input"
              value={mmClientSecret}
              onChange={(e) => setMmClientSecret(e.target.value)}
              placeholder="默认已内置 OAuth Client Secret"
            />
          </label>
        </div>
        <p className="sub" style={{ margin: '8px 0 0' }}>
          默认使用内网 Mattermost（<code>http://10.201.1.70:8065</code>）与内置 OAuth 应用；设置面板未填写时自动使用默认值。
        </p>
        <p className="sub" style={{ margin: '8px 0 0' }}>
          单点登录回调地址：<code>{window.location.origin}/api/auth/mattermost/callback</code>
          （在 Mattermost 的 OAuth 2.0 应用里登记这个地址）。保存后会自动打开浏览器用 Mattermost 登录，并把当前用户标记为在线。
        </p>

        <label className="field" style={{ marginTop: 10 }}>
          <span>默认转发频道</span>
          <div style={{ display: 'flex', gap: 8 }}>
            <Select
              className="input"
              style={{ flex: 1, minWidth: 200 }}
              value={mmChannelId}
              options={[
                { value: '', label: '不指定（每次转发时选）' },
                ...mmChannels.map((c) => ({
                  value: c.id,
                  label: `${c.teamName} / #${c.displayName}${c.type === 'P' ? '（私有）' : ''}`,
                })),
              ]}
              onChange={(id) => {
                const value = String(id ?? '');
                const c = mmChannels.find((x) => x.id === value);
                setMmChannelId(value);
                setMmChannelName(c ? `${c.teamName} / #${c.displayName}` : '');
              }}
            />
            <Button className="btn" disabled={mmChannelsBusy} onClick={() => void loadMmChannels(true)}>
              {mmChannelsBusy ? '加载中…' : '刷新频道'}
            </Button>
            <Button
              className="btn"
              disabled={!mmChannelId}
              onClick={async () => {
                try {
                  await patchSettings({ mattermostChannelId: mmChannelId, mattermostChannelName: mmChannelName });
                  onToast('已保存默认转发频道');
                } catch (e) {
                  onToast(String(e));
                }
              }}
            >
              保存频道
            </Button>
          </div>
        </label>

        {mmStatus?.configured && !mmStatus.ok && (
          <div className="colleague-note warn" style={{ marginBottom: 10 }}>{mmStatus.error ?? '连接失败，请检查地址和 Token'}</div>
        )}

        <div className="settings-actions">
          <Button type="primary"
            className="btn primary"
            disabled={mmBusy}
            onClick={async () => {
              setMmBusy(true);
              try {
                await patchSettings({
                  mattermostUrl: mmUrl.trim(),
                  mattermostToken: mmToken.trim(),
                  mattermostClientId: mmClientId.trim(),
                  mattermostClientSecret: mmClientSecret.trim(),
                  mattermostBridgeEnabled: mmBridgeEnabled,
                  mattermostAutoReplyPolicy: mmReplyPolicy,
                  mattermostAutoReplyPersona: mmReplyPersona,
                  mattermostAutoReplyAllowList: mmReplyAllow,
                  mattermostAutoReplyKeywords: mmReplyKeywords,
                });
                const st = await fetchMattermostStatus();
                setMmStatus(st);
                void loadMmChannels();
                const canSso = !!mmUrl.trim() && !!mmClientId.trim() && !!mmClientSecret.trim();
                if (canSso) {
                  onToast('Mattermost 配置已保存，正在打开单点登录…');
                  onMattermostSaved?.(true);
                } else {
                  onToast(st.mock
                    ? '当前使用服务端模拟 Mattermost（不填地址/Token 时可用）'
                    : st.ok ? `Mattermost 已连接${st.bot ? `：@${st.bot.username}` : ''}` : st.error ?? 'Mattermost 连接失败');
                }
              } catch (e) {
                onToast(String(e));
              } finally {
                setMmBusy(false);
              }
            }}
          >
            {mmBusy ? '连接中…' : '保存并测试'}
          </Button>
          <Button
            className="btn"
            onClick={async () => {
              const st = await fetchMattermostStatus();
              setMmStatus(st);
              onToast(st.mock ? '当前是服务端模拟 Mattermost' : st.ok ? 'Mattermost 正常' : st.error ?? 'Mattermost 未配置');
            }}
          >
            仅检测
          </Button>
        </div>
        <p className="sub" style={{ margin: '10px 0 0' }}>
          不填地址 / Token 时使用服务端模拟 Mattermost：找同事返回模拟通讯录，转发只记录在服务端、不会真的发出。
          填好之后自动切到真实 Mattermost。已通过单点登录时，转发频道、发私信、找同事会优先使用你的 Mattermost 身份（以你本人发出，需先加入目标频道），Bot / 系统 Token 可留空或作为兜底；未登录单点登录时使用 Bot Token。
        </p>

        <div className="mm-bridge-box">
          <div className="card-head">
            <div>
              <h3 style={{ fontSize: 13 }}>私聊同步与自动回复</h3>
              <p className="sub" style={{ marginBottom: 0 }}>
                别人给你发 Mattermost 私聊，或在频道/群组里 @你，会同步显示在 S-BOT 消息列表；你在 S-BOT 里回复会以你的身份发回 Mattermost。
              </p>
            </div>
            <label className="mm-toggle" title="关闭后不同步 Mattermost 私聊和频道 @我 的消息">
              <Checkbox checked={mmBridgeEnabled} onChange={(e) => setMmBridgeEnabled(e.target.checked)} />
              同步私聊 / @我
            </label>
          </div>

          <div className="two" style={{ marginTop: 10 }}>
            <label className="field"><span>自动回复策略</span>
              <Select
                className="input"
                style={{ width: '100%' }}
                value={mmReplyPolicy}
                options={[
                  { value: 'off', label: '不自动回复（只展示，我手动回）' },
                  { value: 'all', label: '全部私聊和频道 @我 都自动回复' },
                  { value: 'allowlist', label: '仅白名单联系人自动回复' },
                  { value: 'keywords', label: '仅消息包含关键词时自动回复' },
                ]}
                onChange={(value) => setMmReplyPolicy(value as 'off' | 'all' | 'allowlist' | 'keywords')}
              />
            </label>
            {mmReplyPolicy === 'allowlist' && (
              <label className="field"><span>白名单 Mattermost 用户名（逗号/换行分隔）</span>
                <Input.TextArea
                  className="input"
                  rows={2}
                  value={mmReplyAllow}
                  onChange={(e) => setMmReplyAllow(e.target.value)}
                  placeholder="如 zhangsan, lisi"
                />
              </label>
            )}
            {mmReplyPolicy === 'keywords' && (
              <label className="field"><span>触发关键词（逗号/换行分隔）</span>
                <Input.TextArea
                  className="input"
                  rows={2}
                  value={mmReplyKeywords}
                  onChange={(e) => setMmReplyKeywords(e.target.value)}
                  placeholder="如 在吗, 帮忙, 急"
                />
              </label>
            )}
          </div>

          {mmReplyPolicy !== 'off' && (
            <label className="field" style={{ marginTop: 10 }}>
              <span>我的语气 / 自动回复要求（S-BOT 会按这个风格替你回复）</span>
              <Input.TextArea
                className="input"
                rows={3}
                value={mmReplyPersona}
                onChange={(e) => setMmReplyPersona(e.target.value)}
                placeholder="例如：说话简洁直接、口语化、常用“好的”“收到”，不要长篇大论，不要暴露 AI 身份…"
              />
            </label>
          )}

          <div className="settings-actions" style={{ marginTop: 10 }}>
            <Button
              className="btn"
              disabled={mmBusy}
              onClick={async () => {
                setMmBusy(true);
                try {
                  await patchSettings({
                    mattermostBridgeEnabled: mmBridgeEnabled,
                    mattermostAutoReplyPolicy: mmReplyPolicy,
                    mattermostAutoReplyPersona: mmReplyPersona,
                    mattermostAutoReplyAllowList: mmReplyAllow,
                    mattermostAutoReplyKeywords: mmReplyKeywords,
                  });
                  onToast(mmBridgeEnabled ? '私聊同步与回复策略已保存' : '已关闭私聊同步');
                } catch (e) {
                  onToast(String(e));
                } finally {
                  setMmBusy(false);
                }
              }}
            >
              保存回复策略
            </Button>
            <span className="sub" style={{ margin: 0 }}>
              自动回复需已单点登录 Mattermost；使用默认模型按你的语气生成，并以你的身份发出。图片消息会同步显示，默认模型支持视觉时可识别图片。
            </span>
          </div>
        </div>
      </div>
      )}

      <div className="set-card">
        <div className="card-head">
          <div>
            <h3>知识库（RAGFlow）</h3>
            <p className="sub" style={{ marginBottom: 0 }}>启用的知识库才会出现在智能体绑定里，回答时自动检索并标引用。</p>
          </div>
          <b className={kbStatus?.ok ? 'ok-text' : 'warn-text'}>
            {kbStatus ? (kbStatus.ok ? '● 正常' : '● 未连接') : '● 检测中'}
          </b>
        </div>

        <div className="two" style={{ marginTop: 12 }}>
          <label className="field"><span>RAGFlow 地址</span>
            <Input className="input" value={rfUrl} onChange={(e) => setRfUrl(e.target.value)} placeholder="http://10.200.25.16:8080" />
          </label>
          <label className="field"><span>API Key</span>
            <Input.Password className="input" value={rfKey} onChange={(e) => setRfKey(e.target.value)} placeholder="在 RAGFlow 里生成" />
          </label>
        </div>

        <div className="settings-actions">
          <Button type="primary"
            className="btn primary"
            disabled={kbBusy}
            onClick={async () => {
              try {
                await patchSettings({ ragflowBaseUrl: rfUrl.trim(), ragflowApiKey: rfKey.trim() });
                await loadKb(true);
                onKbChanged?.();
                onToast('RAGFlow 设置已保存');
              } catch (e) {
                onToast(String(e));
              }
            }}
          >
            保存并连接
          </Button>
          <Button className="btn" disabled={kbBusy} onClick={() => void loadKb(true)}>测试连接</Button>
        </div>

        {kbStatus?.error && (
          <p className="sub" style={{ margin: '8px 0 0', color: 'var(--warn)' }}>{kbStatus.error}</p>
        )}

        <div className="settings-actions" style={{ marginTop: 12 }}>
          <Button className="btn" onClick={() => setKbManageOpen(true)}>管理知识库</Button>
          <span className="sub" style={{ margin: 0 }}>
            已启用 {kbs.filter((k) => k.enabled).length} 个 · 共 {kbs.length} 个
          </span>
        </div>
      </div>

      <div className="set-card">
        <div className="card-head">
          <div>
            <h3>Seafile 同步到知识库</h3>
            <p className="sub" style={{ marginBottom: 0 }}>
              定时把 Seafile 指定资料库/目录同步到 RAGFlow 数据集（使用上方 RAGFlow 配置；增量检测 + 内容去重，Seafile 只读）。
            </p>
          </div>
          <b className={sfStatus?.configured ? (sfStatus.enabled ? (sfStatus.error ? 'warn-text' : 'ok-text') : 'warn-text') : 'warn-text'}>
            {sfStatus?.running ? '● 同步中…' : sfStatus?.configured ? (sfStatus.enabled ? '● 已启用' : '● 未启用') : '● 未配置'}
          </b>
        </div>

        <div className="two" style={{ marginTop: 12 }}>
          <label className="field"><span>Seafile 地址</span>
            <Input className="input" value={sfUrl} onChange={(e) => setSfUrl(e.target.value)} placeholder="http://10.201.2.46:8000" />
          </label>
          <label className="field"><span>同步账号</span>
            <Input className="input" value={sfUser} onChange={(e) => setSfUser(e.target.value)} placeholder="只读专用账号" />
          </label>
          <label className="field"><span>密码</span>
            <Input.Password className="input" value={sfPass} onChange={(e) => setSfPass(e.target.value)} placeholder="Seafile 密码" />
          </label>
          <label className="field"><span>同步周期（分钟）</span>
            <Input className="input" type="number" min={1} max={1440} value={sfMinutes} onChange={(e) => setSfMinutes(Number(e.target.value) || 30)} />
          </label>
        </div>

        <div className="settings-actions sf-top-actions">
          <Button type="primary"
            className="btn primary sf-test-btn"
            disabled={sfBusy || sfReposBusy}
            onClick={async () => {
              setSfBusy(true);
              try {
                await patchSettings({ seafileUrl: sfUrl.trim(), seafileUsername: sfUser.trim(), seafilePassword: sfPass });
                const r = await testSeafileConnection();
                if (r.ok) {
                  setSfRepos(r.repos ?? []);
                  onToast(`Seafile 连接成功，可见 ${r.repos?.length ?? 0} 个资料库`);
                } else {
                  onToast(r.error ?? 'Seafile 连接失败');
                }
                await loadSfStatus();
              } catch (e) {
                onToast(String((e as Error)?.message ?? e));
              } finally {
                setSfBusy(false);
              }
            }}
          >
            {sfBusy ? '测试中…' : '保存并测试连接'}
          </Button>
          <Button
            className="btn"
            disabled={sfReposBusy || !sfUrl.trim() || !sfUser.trim() || !sfPass}
            onClick={() => void loadSfRepos(true)}
          >
            {sfReposBusy ? '加载中…' : '加载资料库'}
          </Button>
          {sfRepos.length > 0 && <span className="sub" style={{ margin: 0 }}>可见 {sfRepos.length} 个资料库</span>}
        </div>
        {sfStatus && !sfStatus.configured && sfStatus.missing?.length > 0 && (
          <div className="sf-missing-hint">
            同步配置还不完整，缺少：{sfStatus.missing.join('；')}
          </div>
        )}

        <div style={{ marginTop: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
            <b style={{ fontSize: 12 }}>同步映射</b>
            <span className="sub" style={{ margin: 0 }}>资料库/目录 → RAGFlow 数据集（数据集不存在会自动创建）</span>
            <Button
              className="btn"
              style={{ marginLeft: 'auto' }}
              onClick={() => setSfMappings((prev) => [...prev, {
                id: `mp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
                repo: '',
                path: '/',
                dataset: '',
              }])}
            >
              添加映射
            </Button>
          </div>
          {sfMappings.length === 0 && <div className="sub">还没有映射，点「添加映射」配置一条。</div>}
          {sfMappings.map((m, idx) => (
            <div key={m.id || idx} className="sf-mapping-row">
              <Input
                className="input"
                list="seafile-repo-list"
                value={m.repo}
                placeholder="Seafile 资料库（名称或 repo_id）"
                onChange={(e) => setSfMappings((prev) => prev.map((x) => (x.id === m.id ? { ...x, repo: e.target.value } : x)))}
              />
              <Input
                className="input"
                value={m.path}
                placeholder="目录路径，如 /项目资料（/ 表示全库）"
                onChange={(e) => setSfMappings((prev) => prev.map((x) => (x.id === m.id ? { ...x, path: e.target.value } : x)))}
              />
              <Input
                className="input"
                list="seafile-dataset-list"
                value={m.dataset}
                placeholder="RAGFlow 数据集名称"
                onChange={(e) => setSfMappings((prev) => prev.map((x) => (x.id === m.id ? { ...x, dataset: e.target.value } : x)))}
              />
              <Button danger
                className="btn danger"
                style={{ width: 'auto' }}
                onClick={() => setSfMappings((prev) => prev.filter((x) => x.id !== m.id))}
              >
                删除
              </Button>
            </div>
          ))}
          <datalist id="seafile-repo-list">
            {sfRepos.map((r) => (
              <option key={r.id} value={r.name}>{r.id}{r.encrypted ? ' · 已加密' : ''}</option>
            ))}
          </datalist>
          <datalist id="seafile-dataset-list">
            {kbs.map((k) => <option key={k.id} value={k.name} />)}
          </datalist>
        </div>

        <div className="two" style={{ marginTop: 10 }}>
          <label className="field"><span>文件类型白名单（逗号分隔）</span>
            <Input className="input" value={sfExts} onChange={(e) => setSfExts(e.target.value)} />
          </label>
          <label className="field"><span>单文件大小上限（MB）</span>
            <Input className="input" type="number" min={1} max={10240} value={sfMaxMb} onChange={(e) => setSfMaxMb(Number(e.target.value) || 100)} />
          </label>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'center', marginTop: 10 }}>
          <label className="mm-toggle">
            <Checkbox checked={sfEnabled} onChange={(e) => setSfEnabled(e.target.checked)} />
            启用定时同步（S-BOT 运行时生效）
          </label>
          <label className="mm-toggle">
            <Checkbox checked={sfDedup} onChange={(e) => setSfDedup(e.target.checked)} />
            内容哈希去重（同内容多路径只存一份）
          </label>
        </div>

        <div className="settings-actions" style={{ marginTop: 12 }}>
          <Button type="primary"
            className="btn primary"
            disabled={sfBusy}
            onClick={async () => {
              setSfBusy(true);
              try {
                await saveSeafileSettings();
                onToast(sfEnabled ? 'Seafile 同步设置已保存，将按周期运行' : 'Seafile 同步设置已保存（定时同步未启用）');
                await loadSfStatus();
              } catch (e) {
                onToast(String((e as Error)?.message ?? e));
              } finally {
                setSfBusy(false);
              }
            }}
          >
            保存同步设置
          </Button>
          <Button
            className="btn"
            disabled={sfBusy || sfStatus?.running}
            onClick={async () => {
              setSfBusy(true);
              try {
                const r = await triggerSeafileSync();
                setSfStatus(r.status);
                onToast(r.started ? '已开始同步，稍后查看状态和日志' : '同步正在进行中');
              } catch (e) {
                onToast(String((e as Error)?.message ?? e));
              } finally {
                setSfBusy(false);
              }
            }}
          >
            {sfStatus?.running ? '同步中…' : '立即同步'}
          </Button>
          <Button
            className="btn"
            onClick={() => {
              setSfLogOpen(true);
              void loadSfStatus();
            }}
          >
            查看同步日志
          </Button>
          {sfStatus?.lastRun && (
            <span className="sub" style={{ margin: 0 }}>
              上次同步 {new Date(sfStatus.lastRun.finishedAt).toLocaleString()}：新增 {sfStatus.lastRun.added} / 更新 {sfStatus.lastRun.updated} / 删除 {sfStatus.lastRun.deleted} / 去重 {sfStatus.lastRun.deduped} / 待密码 {sfStatus.lastRun.locked ?? 0} / 失败 {sfStatus.lastRun.failed}
            </span>
          )}
        </div>

        {sfStatus && (
          <div className="sub" style={{ marginTop: 8 }}>
            已跟踪 {sfStatus.stats.files} 个文件（已完成 {sfStatus.stats.done} / 解析中 {sfStatus.stats.parsing} / 失败 {sfStatus.stats.failed} / 待解除密码 {sfStatus.stats.locked ?? 0}），管理 {sfStatus.stats.managedDocs} 个 RAGFlow 文档。
            {sfStatus.error && <span style={{ color: 'var(--warn)' }}> 最近错误：{sfStatus.error}</span>}
          </div>
        )}

        {sfStatus && (sfStatus.lockedFiles?.length ?? 0) > 0 && (
          <div className="sf-locked-box">
            <div className="sf-locked-head">
              <b>待解除密码 {sfStatus.lockedFiles!.length} 个</b>
              <span className="sub" style={{ margin: 0 }}>
                这些文件带打开密码，RAGFlow 无法解析。输入密码后 S-BOT 会解密副本并上传（不修改 Seafile 原文件，密码不保存）；不想上传的文件可点「删除」从列表移除，不会解密上传。
              </span>
              <Button type="primary"
                className="btn primary"
                style={{ marginLeft: 'auto' }}
                onClick={() => openSfUnlock(sfStatus.lockedFiles!.map((f) => f.key))}
              >
                输入密码批量解除
              </Button>
            </div>
            <div className="sf-locked-list">
              {sfStatus.lockedFiles!.map((f) => (
                <div key={f.key} className="sf-locked-row">
                  <div className="sf-locked-main">
                    <b title={f.path}>{f.repoName}{f.path}</b>
                    <span className="sub" style={{ margin: 0 }}>
                      {f.encryptionLabel} · {f.size >= 1024 * 1024 ? `${(f.size / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(f.size / 1024))} KB`} · 目标数据集：{f.datasetName}
                      {f.lastUnlockError ? ` · 上次失败：${f.lastUnlockError}` : ''}
                    </span>
                  </div>
                  <div className="sf-locked-actions">
                    <Button className="btn" disabled={sfDismissBusy} onClick={() => openSfUnlock([f.key])}>解除密码</Button>
                    <Button danger
                      className="btn danger"
                      disabled={sfDismissBusy}
                      title="从待解除密码列表删除，不解除密码也不上传该文件"
                      onClick={() => requestDismissSfLocked([f.key], `${f.repoName}${f.path}`)}
                    >
                      删除
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {sfLogOpen && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setSfLogOpen(false); }}>
          <div className="sheet sf-log-sheet">
            <div className="sheet-head">
              <h3>Seafile 同步日志</h3>
              <p>状态每 5 秒自动刷新；日志文件：{sfStatus?.logFile ?? 'seafile-sync.log'}</p>
            </div>
            <div className="sheet-body">
              <div className="sf-log-status">
                <div><span>配置</span><b className={sfStatus?.configured ? 'ok-text' : 'warn-text'}>{sfStatus?.configured ? '已配置' : '未配置'}</b></div>
                <div><span>定时同步</span><b className={sfStatus?.enabled ? 'ok-text' : 'warn-text'}>{sfStatus?.enabled ? `已启用（每 ${sfStatus.intervalMinutes} 分钟）` : '未启用'}</b></div>
                <div><span>当前</span><b>{sfStatus?.running ? '正在同步…' : '空闲'}</b></div>
                <div><span>跟踪文件</span><b>{sfStatus?.stats.files ?? 0}（完成 {sfStatus?.stats.done ?? 0} / 解析中 {sfStatus?.stats.parsing ?? 0} / 失败 {sfStatus?.stats.failed ?? 0} / 待解除密码 {sfStatus?.stats.locked ?? 0}）</b></div>
                <div><span>管理文档</span><b>{sfStatus?.stats.managedDocs ?? 0} · 待删除 {sfStatus?.stats.pendingDeletes ?? 0}</b></div>
                <div><span>上次同步</span><b>{sfStatus?.lastRun ? `${new Date(sfStatus.lastRun.finishedAt).toLocaleString()} · 新增 ${sfStatus.lastRun.added} / 更新 ${sfStatus.lastRun.updated} / 删除 ${sfStatus.lastRun.deleted} / 去重 ${sfStatus.lastRun.deduped} / 待密码 ${sfStatus.lastRun.locked ?? 0} / 失败 ${sfStatus.lastRun.failed}` : '尚未同步'}</b></div>
              </div>
              {sfStatus?.missing?.length ? (
                <div className="sf-missing-hint" style={{ marginTop: 8 }}>缺少配置：{sfStatus.missing.join('；')}</div>
              ) : null}
              {sfStatus?.lastRun?.errors?.length ? (
                <div className="sf-log-errors">
                  <b>最近错误：</b>
                  {sfStatus.lastRun.errors.slice(-10).map((err, i) => <div key={i}>{err}</div>)}
                </div>
              ) : null}
              <pre className="sf-log-preview sf-log-full">{sfStatus?.logs?.length ? sfStatus.logs.slice(-200).join('\n') : '暂无同步日志（触发一次同步后会在这里显示每轮摘要和错误）'}</pre>
            </div>
            <div className="sheet-foot">
              <Button
                className="btn"
                onClick={() => { void loadSfStatus(); onToast('已刷新同步日志'); }}
              >
                刷新
              </Button>
              <Button
                className="btn"
                disabled={!sfStatus?.logs?.length}
                onClick={() => {
                  const text = (sfStatus?.logs ?? []).join('\n');
                  void navigator.clipboard.writeText(text)
                    .then(() => onToast('已复制同步日志'))
                    .catch(() => onToast('复制失败'));
                }}
              >
                复制日志
              </Button>
              <Button type="primary" className="btn primary" onClick={() => setSfLogOpen(false)}>关闭</Button>
            </div>
          </div>
        </div>
      )}

      {sfUnlockOpen && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) closeSfUnlock(); }}>
          <div className="sheet sf-unlock-sheet">
            <div className="sheet-head">
              <h3>解除文件密码并同步 RAGFlow</h3>
              <p>密码只用于本次解密请求，仅保存在本次请求内存中，不保存到磁盘或日志，也不会修改 Seafile 里的原文件。</p>
            </div>
            <div className="sheet-body">
              <div className="sf-unlock-field">
                <span>文件打开密码</span>
                <Input.Password
                  className="input"
                  autoComplete="new-password"
                  value={sfUnlockPassword}
                  disabled={sfUnlockBusy}
                  placeholder="输入文件密码（同一密码会依次尝试下面勾选的文件）"
                  onChange={(e) => setSfUnlockPassword(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !sfUnlockBusy) void submitSfUnlock(); }}
                />
              </div>
              <div className="sf-unlock-files">
                <div className="sf-unlock-files-head">
                  <b>要解除的文件（已选 {sfUnlockKeys.length} / 待解锁 {sfStatus?.lockedFiles?.length ?? 0}）</b>
                  <Button
                    className="btn"
                    disabled={sfUnlockBusy || !(sfStatus?.lockedFiles?.length)}
                    onClick={() => setSfUnlockKeys((sfStatus?.lockedFiles ?? []).map((f) => f.key))}
                  >
                    全选
                  </Button>
                </div>
                {(sfStatus?.lockedFiles ?? []).map((f) => (
                  <label key={f.key} className="sf-unlock-file">
                    <Checkbox
                      checked={sfUnlockKeys.includes(f.key)}
                      disabled={sfUnlockBusy}
                      onChange={(e) => setSfUnlockKeys((prev) => (e.target.checked ? [...new Set([...prev, f.key])] : prev.filter((k) => k !== f.key)))}
                    />
                    <span>
                      <b>{f.repoName}{f.path}</b>
                      <span className="sub" style={{ margin: 0 }}>{f.encryptionLabel} · 真实格式 {f.realFormat || '未知'} · 目标数据集 {f.datasetName}</span>
                    </span>
                  </label>
                ))}
                {!(sfStatus?.lockedFiles?.length) && <div className="sub">当前没有待解除密码的文件。</div>}
              </div>
              {sfUnlockError && <div className="sf-unlock-error">{sfUnlockError}</div>}
              {sfUnlockResults.length > 0 && (
                <div className="sf-unlock-results">
                  {sfUnlockResults.map((r) => (
                    <div key={r.key} className={r.ok ? 'ok-text' : 'warn-text'}>
                      {r.ok
                        ? `✅ ${r.repoName}${r.path}：已解除密码并上传${r.correctedExt ? `（按真实格式 .${r.realFormat} 修正后缀）` : ''}，等待 RAGFlow 解析`
                        : `❌ ${r.repoName}${r.path}：${r.error || '解除失败'}`}
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="sheet-foot">
              <Button className="btn" disabled={sfUnlockBusy} onClick={closeSfUnlock}>{sfUnlockResults.some((r) => r.ok) ? '关闭' : '取消'}</Button>
              <Button type="primary" className="btn primary" disabled={sfUnlockBusy || !sfUnlockPassword || !sfUnlockKeys.length} onClick={() => void submitSfUnlock()}>
                {sfUnlockBusy ? '解密并上传中…' : '解密并同步到 RAGFlow'}
              </Button>
            </div>
          </div>
        </div>
      )}

      <div className="set-card">
        <h3>高级</h3>
        <div className="two">
          <label className="field"><span>请求超时（秒）</span><Input className="input" defaultValue="120" /></label>
          <label className="field"><span>HTTP 代理</span><Input className="input" placeholder="留空则不使用" /></label>
        </div>
      </div>

      <div className="set-card">
        <h3>数据</h3>
        <p className="sub">本地版的数据库在 <code>userData/sbot.db</code>。</p>
        <div className="settings-actions">
          <Button className="btn" onClick={() => onToast('数据目录：userData/sbot.db')}>查看数据位置</Button>
        </div>
      </div>

      <div className="set-card">
        <div className="card-head">
          <div>
            <h3>GitLab</h3>
            <p className="sub" style={{ marginBottom: 0 }}>
              配置 GitLab 地址和 Access Token 后，可以在「GitLab 消息」页绑定仓库、看分支提交和 MR、自动审查并回写评论/测试结果。
            </p>
          </div>
        </div>
        <label className="field">
          <span>GitLab 地址</span>
          <Input className="input" value={glUrl} onChange={(e) => setGlUrl(e.target.value)} placeholder="http://gitlab.example.com" />
        </label>
        <label className="field">
          <span>Access Token（需要 api 权限）</span>
          <Input.Password className="input" value={glToken} onChange={(e) => setGlToken(e.target.value)} placeholder="glpat-..." />
        </label>
        <div className="settings-actions">
          <Button type="primary"
            className="btn primary"
            disabled={glBusy}
            onClick={async () => {
              setGlBusy(true);
              setGlStatus('');
              try {
                await patchSettings({ gitlabBaseUrl: glUrl.trim(), gitlabToken: glToken.trim() });
                const r = await testGitlab();
                setGlStatus(`连接成功：${r.name || r.username}`);
                onToast('GitLab 配置已保存');
              } catch (e) {
                setGlStatus(String((e as Error).message ?? e));
              } finally {
                setGlBusy(false);
              }
            }}
          >
            {glBusy ? '保存中…' : '保存并测试连接'}
          </Button>
          {glStatus && <span className="sub" style={{ margin: 0 }}>{glStatus}</span>}
        </div>
      </div>

      <div className="set-card">
        <div className="card-head">
          <div>
            <h3>Git 凭据（HTTPS）</h3>
            <p className="sub" style={{ marginBottom: 0 }}>
              可选：代码面板 Git 推送 / 拉取走 HTTPS 时使用这里的用户名和 Token/密码（通过 GIT_ASKPASS 提供给 git，不会写进命令参数或日志）。
              留空则使用系统 Git 凭据管理器 / SSH key。
            </p>
          </div>
        </div>
        <div className="two" style={{ marginTop: 12 }}>
          <label className="field"><span>用户名</span>
            <Input
              className="input"
              value={gitUser}
              onChange={(e) => setGitUser(e.target.value)}
              placeholder="oauth2（GitLab 默认）"
            />
          </label>
          <label className="field"><span>Token / 密码</span>
            <Input.Password
              className="input"
              value={gitToken}
              onChange={(e) => setGitToken(e.target.value)}
              placeholder="留空则不用应用内凭据"
            />
          </label>
        </div>
        <div className="settings-actions">
          <Button type="primary"
            className="btn primary"
            disabled={gitCredBusy}
            onClick={async () => {
              setGitCredBusy(true);
              try {
                await patchSettings({ gitCredentialUsername: gitUser.trim(), gitCredentialToken: gitToken.trim() });
                onToast(gitToken.trim() ? 'Git 凭据已保存' : '已清除应用内 Git 凭据，将使用系统凭据');
              } catch (e) {
                onToast(String((e as Error).message ?? e));
              } finally {
                setGitCredBusy(false);
              }
            }}
          >
            {gitCredBusy ? '保存中…' : '保存 Git 凭据'}
          </Button>
        </div>
        <p className="sub" style={{ margin: '10px 0 0' }}>
          凭据保存在本机数据库；GitLab 用户名一般填 <code>oauth2</code>，Token 用有 write_repository 权限的 Personal/Project Access Token 即可。
        </p>
      </div>

      <div className="set-card">
        <div className="card-head">
          <div>
            <h3>服务端</h3>
            <p className="sub" style={{ marginBottom: 0 }}>
              本机作为一台 S-BOT 终端接入，每 10 秒上报个人信息、在线状态和已共享的智能体 / 技能。不填地址默认上报到 {`http://10.201.2.38:8085`}，服务端按内容判断是否需要更新这台终端。
            </p>
          </div>
          <b className={sbotStatus?.lastError ? 'warn-text' : 'ok-text'}>
            {sbotStatus?.lastError ? '● 上报异常' : '● 已接入'}
          </b>
        </div>
        <label className="field" style={{ marginTop: 12 }}>
          <span>服务端地址（留空使用默认，不带 /sbot）</span>
          <Input
            className="input"
            value={sbotUrl}
            onChange={(e) => setSbotUrl(e.target.value)}
            placeholder="http://10.201.2.38:8085"
          />
        </label>
        <div className="settings-actions">
          <Button type="primary"
            className="btn primary"
            disabled={sbotBusy}
            onClick={async () => {
              setSbotBusy(true);
              try {
                await patchSettings({ sbotCenterUrl: sbotUrl.trim() });
                const r = await reportToCenterNow();
                setSbotStatus(r);
                onToast(r.ok ? '已上报到服务端' : `上报失败：${r.error ?? '未知错误'}`);
              } catch (e) {
                onToast(String(e));
              } finally {
                setSbotBusy(false);
              }
            }}
          >
            {sbotBusy ? '上报中…' : '保存并上报'}
          </Button>
          <Button
            className="btn"
            disabled={sbotBusy}
            onClick={async () => {
              setSbotBusy(true);
              try {
                const r = await reportToCenterNow();
                setSbotStatus(r);
                onToast(r.ok ? '已上报' : `上报失败：${r.error ?? '未知错误'}`);
              } catch (e) {
                onToast(String(e));
              } finally {
                setSbotBusy(false);
              }
            }}
          >
            立即上报
          </Button>
          {sbotStatus?.lastReportAt ? (
            <span className="sub" style={{ margin: 0 }}>
              上次上报：{new Date(sbotStatus.lastReportAt).toLocaleString()}
            </span>
          ) : null}
          {sbotStatus?.target ? (
            <span className="sub" style={{ margin: 0 }}>
              当前服务端：{sbotStatus.target}
            </span>
          ) : null}
        </div>
        {sbotStatus?.lastError && (
          <p className="sub" style={{ margin: '8px 0 0', color: 'var(--warn)' }}>{sbotStatus.lastError}</p>
        )}
      </div>

      <div className="set-card" data-tour="settings-tls-exceptions">
        <div className="card-head">
          <div>
            <h3>HTTPS 受信站点</h3>
            <p className="sub" style={{ marginBottom: 0 }}>
              内网自签 HTTPS 服务可在此从设置面板自定义添加：粘贴自定义 CA 证书（PEM），或仅对内网自签站点忽略证书校验。添加后 S-BOT 的 Penpot 连接测试与执行引擎都会应用；公网服务请保持严格校验。
            </p>
          </div>
          <b className={tlsExceptions.length ? 'ok-text' : 'warn-text'}>
            {tlsExceptions.length ? `● 已添加 ${tlsExceptions.length} 个站点` : '● 暂无受信站点'}
          </b>
        </div>
        {tlsExceptions.length > 0 && (
          <div className="tls-list">
            {tlsExceptions.map((item) => (
              <div className="tls-row" key={item.id}>
                <div className="tls-row-main">
                  <b>{item.origin}</b>
                  <span className={`tls-mode-tag ${item.mode}`}>{item.mode === 'ca' ? '自定义 CA 证书' : '忽略证书校验（内网自签）'}</span>
                </div>
                <Button className="btn" disabled={tlsBusy} onClick={() => void removeTlsException(item.id)} style={{ whiteSpace: 'nowrap' }}>
                  移除
                </Button>
              </div>
            ))}
          </div>
        )}
        <div className="field" style={{ marginTop: 12 }}>
          <span>站点地址（HTTPS 服务源地址，例如 https://10.200.26.183:9443）</span>
          <Input
            className="input"
            value={tlsOriginInput}
            onChange={(e) => setTlsOriginInput(e.target.value)}
            placeholder="https://10.200.26.183:9443"
          />
        </div>
        <div className="field">
          <span>信任方式</span>
          <Select
            className="input"
            style={{ width: '100%' }}
            value={tlsModeInput}
            options={[
              { value: 'insecure', label: '忽略 HTTPS 证书校验（仅内网自签）' },
              { value: 'ca', label: '信任自定义 CA 证书（PEM）' },
            ]}
            onChange={(value) => setTlsModeInput(value === 'ca' ? 'ca' : 'insecure')}
          />
        </div>
        {tlsModeInput === 'ca' && (
          <div className="field">
            <span>CA 证书（PEM，以 -----BEGIN CERTIFICATE----- 开头）</span>
            <Input.TextArea
              className="input"
              rows={4}
              value={tlsCaInput}
              onChange={(e) => setTlsCaInput(e.target.value)}
              placeholder="-----BEGIN CERTIFICATE-----&#10;...&#10;-----END CERTIFICATE-----"
              style={{ fontFamily: 'Consolas, ui-monospace, monospace', fontSize: 11, resize: 'vertical' }}
            />
          </div>
        )}
        <div className="settings-actions" style={{ marginTop: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <Button type="primary" className="btn primary" disabled={tlsBusy} onClick={() => void addTlsException()} style={{ whiteSpace: 'nowrap' }}>
            {tlsBusy ? '处理中…' : '添加站点'}
          </Button>
          <span className="sub" style={{ margin: 0 }}>
            添加/移除后执行引擎会自动重启以应用新的证书信任配置。Penpot 使用 https://10.200.26.183:9443 时，把该地址添加到上方列表即可。
          </span>
        </div>
      </div>

      <div className="set-card" data-tour="settings-jmeter">
        <div className="card-head">
          <div>
            <h3>压测（JMeter MCP）</h3>
            <p className="sub" style={{ marginBottom: 0 }}>
              不内置 JMeter。配置本机 JMeter 地址后，执行引擎自动获得 <code>jmeter_build_plan</code> / <code>jmeter_run_test</code> / <code>jmeter_run_status</code> / <code>jmeter_stop_test</code> / <code>jmeter_analyze_jtl</code> 工具：智能体可按确认后的接口顺序生成 .jmx、后台异步压测、查询进度或停止，并生成含 SLA 判定、TPS、P95/P99、接口明细和错误汇总的压测报告。
            </p>
          </div>
          <b className={jmeterEnabled && jmeterPath.trim() ? 'ok-text' : 'warn-text'}>
            {jmeterEnabled && jmeterPath.trim() ? '● 已启用' : jmeterEnabled ? '● 待配置地址' : '● 未启用'}
          </b>
        </div>
        <div className="field" style={{ marginTop: 12 }}>
          <span>JMeter 地址（jmeter.bat 完整路径或 JMETER_HOME 目录）</span>
          <Input
            className="input"
            value={jmeterPath}
            onChange={(e) => setJmeterPath(e.target.value)}
            placeholder="例如 J:\apache-jmeter-5.6.3\bin\jmeter.bat 或 J:\apache-jmeter-5.6.3"
          />
        </div>
        <div className="field">
          <span>Java 路径（可选，JAVA_HOME；不填使用系统 Java）</span>
          <Input
            className="input"
            value={jmeterJavaHome}
            onChange={(e) => setJmeterJavaHome(e.target.value)}
            placeholder="例如 C:\Program Files\Java\jdk-17"
          />
        </div>
        <div className="settings-actions" style={{ marginTop: 8, alignItems: 'center' }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--text-dim)', marginRight: 'auto', cursor: 'pointer' }}>
            <Switch size="small" checked={jmeterEnabled} onChange={(checked) => setJmeterEnabled(checked)} />
            启用 JMeter MCP 工具
          </label>
          <Button className="btn" disabled={jmeterBusy} onClick={() => void checkJmeterNow()}>
            {jmeterBusy ? '处理中…' : '检测 JMeter'}
          </Button>
          <Button type="primary" className="btn primary" disabled={jmeterBusy} onClick={() => void saveJmeter()}>
            保存
          </Button>
        </div>
        {jmeterCheck && (
          <p className="sub" style={{ margin: '8px 0 0', color: jmeterCheck.ok ? 'var(--success, #3ddc97)' : 'var(--warn)' }}>
            {jmeterCheck.ok
              ? `检测通过：${jmeterCheck.version || 'JMeter 可用'}${jmeterCheck.bin ? ` · ${jmeterCheck.bin}` : ''}`
              : `检测失败：${jmeterCheck.error || '未知错误'}`}
          </p>
        )}
        <p className="sub" style={{ margin: '8px 0 0' }}>
          保存后会重启执行引擎，正在跑的任务会中断。压测结果默认保存在数据目录的 jmeter-results 目录。
        </p>
      </div>

      <div className="set-card settings-browser-card" data-tour="settings-browser">
        <div className="card-head">
          <div>
            <h3>浏览器操作</h3>
            <p className="sub" style={{ marginBottom: 0 }}>
              安装包已内置浏览器离线包（node + Playwright MCP + Chromium）。点「加载浏览器插件」解压到本机后，执行引擎会多出浏览器工具，智能体可以打开网页、点击、填表和截图；浏览器窗口会显示在执行引擎所在的电脑上。
            </p>
          </div>
          <Switch checked={browserEnabled} onChange={(checked) => setBrowserEnabled(checked)} />
        </div>

        <div className="browser-kit-row">
          <span className="sub" style={{ margin: 0 }}>
            离线包：{browserKit?.kitReady ? '已解压' : browserKit?.zipReady ? '已内置，待加载' : '缺失'}
            {browserKit?.dir ? ` · ${browserKit.dir}` : ''}
          </span>
          <Button type="primary"
            className="btn primary"
            disabled={kitBusy || !!browserKitInstall?.running}
            onClick={() => void installKit()}
          >
            {kitBusy || browserKitInstall?.running ? '加载中…' : browserKit?.kitReady ? '重新解压' : '加载浏览器插件'}
          </Button>
        </div>
        {browserKitInstall && (
          <div className="office-install">
            {browserKitInstall.steps.map((s) => (
              <div key={s.key} className={`office-step ${s.status}`}>
                <span className="dot" />
                <span className="label">{s.label}</span>
                {s.detail && <span className="detail">{s.detail}</span>}
              </div>
            ))}
            {browserKitInstall.running && browserKitInstall.log.length > 0 && (
              <pre className="office-log">{browserKitInstall.log.slice(-3).join('\n')}</pre>
            )}
            {browserKitInstall.error && <div className="office-error">{browserKitInstall.error}</div>}
          </div>
        )}
        <label className="field" style={{ marginTop: 12 }}>
          <span>浏览器插件目录（默认用内置解压目录，一般不用改）</span>
          <Input
            className="input"
            value={browserDir}
            onChange={(e) => setBrowserDir(e.target.value)}
            placeholder={browserKit?.dir ?? ''}
          />
        </label>
        <div className="settings-actions" style={{ marginTop: 8 }}>
          <Button
            className="btn"
            disabled={browserDetecting}
            onClick={async () => {
              setBrowserDetecting(true);
              try {
                setBrowserInfo(await fetchBrowserInfo());
                onToast('已检测本机浏览器和离线包');
              } catch (e) {
                onToast(String((e as Error).message ?? e));
              } finally {
                setBrowserDetecting(false);
              }
            }}
          >
            {browserDetecting ? '检测中…' : '自动检测'}
          </Button>
          <Button
            className="btn"
            onClick={async () => {
              const ok = await openBrowserDir();
              if (!ok) onToast('离线包目录不存在，先解压到该目录');
            }}
          >
            打开插件目录
          </Button>
          {browserInfo && (
            <span className="sub" style={{ margin: 0 }}>
              {browserInfo.kitReady ? '离线包已就绪' : '未找到 node / MCP CLI'}
            </span>
          )}
        </div>
        {browserInfo && (
          <p className="sub" style={{ margin: '6px 0 0', wordBreak: 'break-all' }}>
            插件：{browserInfo.cli}
          </p>
        )}
        <label className="field">
          <span>浏览器位置（留空用离线包自带浏览器或系统 Edge）</span>
          <Input
            className="input"
            list="sbot-browser-paths"
            value={browserPath}
            onChange={(e) => setBrowserPath(e.target.value)}
            placeholder="C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
          />
          <datalist id="sbot-browser-paths">
            {(browserInfo?.candidates ?? []).map((c) => (
              <option key={c.path} value={c.path}>{c.name}</option>
            ))}
          </datalist>
        </label>
        <label className="field">
          <span>启动命令（留空自动使用离线包里的 node + MCP CLI）</span>
          <Input
            className="input"
            value={browserCmd}
            onChange={(e) => setBrowserCmd(e.target.value)}
            placeholder="留空即可"
          />
        </label>
        <p className="sub" style={{ margin: '6px 0 0' }}>
          安装包内置了浏览器离线包。点「加载浏览器插件」会解压到本机并执行 import.ps1（把 Playwright MCP 配置合并进本机 OpenCode 配置，不覆盖已有内容），然后自动打开上面的开关。目录里有 `node\node.exe` 和 `mcp\...\cli.js` 时优先用它们；浏览器位置留空时用离线包自带的 Chromium，填了就用指定的 Edge/Chrome。
        </p>
        <div className="settings-actions">
          <Button type="primary"
            className="btn primary"
            disabled={browserBusy}
            onClick={async () => {
              setBrowserBusy(true);
              try {
                await patchSettings({
                  browserEnabled,
                  browserMcpCommand: browserCmd.trim(),
                  browserMcpDir: browserDir.trim(),
                  browserPath: browserPath.trim(),
                });
                onToast(browserEnabled ? '已开启浏览器操作，执行引擎正在重启' : '已关闭浏览器操作，执行引擎正在重启');
              } catch (e) {
                onToast(String(e));
              } finally {
                setBrowserBusy(false);
              }
            }}
          >
            {browserBusy ? '保存中…' : '保存并重启引擎'}
          </Button>
          <span className="sub" style={{ margin: 0 }}>保存会重启执行引擎，正在跑的任务会中断。</span>
        </div>
      </div>

      <PluginSettingsCard onToast={onToast} onSaved={onSaved} />

      <div className="set-card" data-tour="settings-office">
        <div className="card-head">
          <div>
            <h3>Office 工具（docx / pptx）</h3>
            <p className="sub" style={{ marginBottom: 0 }}>
              随安装包附带 Word / PowerPoint 的读取、编辑、创建能力；不做渲染预览，不需要 LibreOffice。
            </p>
          </div>
          <b className={office?.enabled && office?.venvReady ? 'ok-text' : 'warn-text'}>
            {office?.enabled ? (office?.venvReady ? '● 已启用' : '● 需修复') : '● 未启用'}
          </b>
        </div>
        <p className="sub" style={{ margin: '8px 0 0' }}>
          插件：{office?.pluginReady ? '已就绪' : office?.zipReady ? '待解压' : '缺失'} · 内置 Python：{office?.pythonReady ? '已就绪' : '缺失'} · 运行环境：{office?.venvReady ? '已就绪' : '未安装'} · 技能：{office?.skillReady ? '已就绪' : '未安装'}
        </p>
        {office?.error && <p className="sub" style={{ margin: '6px 0 0', color: 'var(--warn)' }}>{office.error}</p>}
        {officeInstall && (
          <div className="office-install">
            {officeInstall.steps.map((s) => (
              <div key={s.key} className={`office-step ${s.status}`}>
                <span className="dot" />
                <span className="label">{s.label}</span>
                {s.detail && <span className="detail">{s.detail}</span>}
              </div>
            ))}
            {officeInstall.running && officeInstall.log.length > 0 && (
              <pre className="office-log">{officeInstall.log.slice(-3).join('\n')}</pre>
            )}
            {officeInstall.error && <div className="office-error">{officeInstall.error}</div>}
          </div>
        )}
        <div className="settings-actions">
          <Button type="primary"
            className="btn primary"
            disabled={officeBusy || !!officeInstall?.running}
            onClick={async () => {
              setOfficeBusy(true);
              try {
                const r = await installOfficeTool();
                if (r.status) setOffice(r.status);
                if (r.install) setOfficeInstall(r.install);
                onToast('开始安装 Office 工具…');
                await trackOfficeInstall();
                onToast('Office 工具已启用（执行引擎正在重启）');
              } catch (e) {
                onToast(String((e as Error).message ?? e));
                void fetchOfficeStatus().then(setOffice).catch(() => { /* ignore */ });
              } finally {
                setOfficeBusy(false);
              }
            }}
          >
            {officeBusy || officeInstall?.running ? '安装中…' : office?.enabled ? '重新安装' : '加载并安装'}
          </Button>
          <Button
            className="btn"
            disabled={officeBusy || !office?.enabled}
            onClick={async () => {
              setOfficeBusy(true);
              try {
                const st = await disableOfficeTool();
                setOffice(st);
                onToast('已停用 Office 工具');
              } catch (e) {
                onToast(String((e as Error).message ?? e));
              } finally {
                setOfficeBusy(false);
              }
            }}
          >
            停用
          </Button>
          <span className="sub" style={{ margin: 0 }}>首次安装会释放内置 Python 并建 venv，约 1–2 分钟；不做渲染。</span>
        </div>
      </div>

      <div className="set-card warn">
        <h3>关于数据库</h3>
        <p className="sub" style={{ margin: 0 }}>
          数据库和 RAGFlow 的 Key 不会放在客户端配置里——本地版写在本机，接入服务器版后由服务端统一管理。
        </p>
      </div>

      <p className="settings-empty" data-settings-empty style={{ display: 'none' }}>
        没有匹配的设置项，换个关键词试试。
      </p>

      {ocModelsOpen && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOcModelsOpen(false); }}>
          <div className="sheet oc-models-sheet">
            <div className="sheet-head">
              <h3>内置可用模型</h3>
              <p>来自执行引擎内置模型目录。点击选中可多选，免费模型无需 Key 即可用。</p>
            </div>
            <div className="sheet-body">
              {ocModelsBusy && <div className="kb-empty">读取中…</div>}
              {!ocModelsBusy && ocModels.length === 0 && <div className="kb-empty">没读到模型，确认执行引擎已启动</div>}
              <div className="kb-list">
                {ocModels.map((m) => {
                  const key = `${m.providerID}/${m.modelID}`;
                  const on = ocPicked.has(key);
                  return (
                    <Button
                      key={key}
                      className={`kb-item ${on ? 'sel' : ''}`}
                      onClick={() => {
                        setOcPicked((prev) => {
                          const next = new Set(prev);
                          if (next.has(key)) next.delete(key); else next.add(key);
                          return next;
                        });
                      }}
                    >
                      <span className="kb-meta">
                        <span className="kb-name">
                          {m.name}
                          {m.free && <span className="mtag free">免费</span>}
                        </span>
                        <span className="kb-sub">{m.providerID} / {m.modelID}{m.limit ? ` · ${Math.round(m.limit / 1000)}k ctx` : ''}</span>
                      </span>
                      <span className="tick">{on ? '✓' : ''}</span>
                    </Button>
                  );
                })}
              </div>
            </div>
            <div className="sheet-foot">
              <span className="foot-note">只显示目录里的模型；实际能否免费以执行引擎为准。</span>
              <Button className="btn" onClick={() => setOcModelsOpen(false)}>取消</Button>
              <Button type="primary"
                className="btn primary"
                disabled={ocPicked.size === 0}
                onClick={async () => {
                  const picked = ocModels.filter((m) => ocPicked.has(`${m.providerID}/${m.modelID}`));
                  await importOpencodeModels(picked);
                  setOcPicked(new Set());
                  setOcModelsOpen(false);
                }}
              >
                添加 {ocPicked.size} 个
              </Button>
            </div>
          </div>
        </div>
      )}

      {importOpen && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setImportOpen(false); }}>
          <div className="sheet">
            <div className="sheet-head">
              <h3>从执行引擎导入模型</h3>
              <p>读本机执行引擎配置里的 providers；API Key 不会带过来，导入后补填。</p>
            </div>
            <div className="sheet-body">
              {importables.length === 0 && <div className="kb-empty">没有读到自定义模型</div>}
              <div className="kb-list">
                {importables.map((m) => {
                  const key = `${m.provider}/${m.model}`;
                  const on = importPicked.has(key);
                  return (
                    <Button
                      key={key}
                      className={`kb-item ${on ? 'sel' : ''}`}
                      onClick={() => {
                        setImportPicked((prev) => {
                          const next = new Set(prev);
                          if (next.has(key)) next.delete(key); else next.add(key);
                          return next;
                        });
                      }}
                    >
                      <span className="kb-meta">
                        <span className="kb-name">{m.name}{m.isDefault ? ' · 默认' : ''}</span>
                        <span className="kb-sub">{m.providerName} · {m.model} · {m.baseUrl || '未填 Base URL'}</span>
                      </span>
                      <span className="tick">{on ? '✓' : ''}</span>
                    </Button>
                  );
                })}
              </div>
            </div>
            <div className="sheet-foot">
              <Button className="btn" onClick={() => setImportOpen(false)}>取消</Button>
              <Button type="primary"
                className="btn primary"
                disabled={importPicked.size === 0}
                onClick={async () => {
                  setImportOpen(false);
                  const picked = importables.filter((m) => importPicked.has(`${m.provider}/${m.model}`));
                  await importModels(picked);
                }}
              >
                导入 {importPicked.size} 个
              </Button>
            </div>
          </div>
        </div>
      )}

      {form && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setForm(null); }}>
          <div className="sheet">
            <div className="sheet-head"><h3>{form.id ? '编辑模型' : '添加模型'}</h3><p>选厂商会自动填好 Base URL 和模型 ID，只需填 Key；也可以切「自定义」连自己的模型。</p></div>
            <div className="sheet-body">
              <label className="field">
                <span>大模型厂商</span>
                <Select
                  className="input"
                  style={{ width: '100%' }}
                  value={form.provider ?? 'custom'}
                  options={[
                    ...PROVIDER_PRESETS.map((p) => ({ value: p.id, label: p.name })),
                    { value: 'custom', label: '自定义' },
                  ]}
                  onChange={(provider) => {
                    const preset = PROVIDER_PRESETS.find((p) => p.id === provider);
                    setForm((f) => {
                      if (!f) return f;
                      if (!preset) {
                        // 自定义：清空厂商预填的模型 ID / Base URL，避免误存成 DeepSeek 默认值
                        return { ...f, provider: 'custom', model: '', baseUrl: '', canTools: true, canStream: true };
                      }
                      return {
                        ...f,
                        provider: preset.id,
                        model: preset.model,
                        baseUrl: preset.baseUrl,
                        name: f.name || preset.name,
                        tools: preset.tools,
                        stream: preset.stream,
                        canTools: preset.tools,
                        canStream: preset.stream,
                      };
                    });
                  }}
                />
              </label>
              <div className="two">
                <label className="field"><span>显示名称 *</span><Input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="DeepSeek Chat" /></label>
                <div className="field">
                  <span>模型 ID *</span>
                  <div className="model-id-picker">
                    {modelIdOptions ? (
                      <Select
                        className="input"
                        style={{ flex: 1, minWidth: 0 }}
                        value={form.model}
                        options={[
                          { value: '', label: `请选择模型（${modelIdOptions.length} 个）` },
                          ...modelIdOptions.map((id) => ({ value: id, label: id })),
                        ]}
                        onChange={(id) => setForm({ ...form, model: String(id ?? '') })}
                      />
                    ) : (
                      <Input className="input" value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} placeholder="deepseek-chat" />
                    )}
                    <Button className="btn" disabled={modelIdBusy} onClick={() => void fetchModelIdList()} title="用 Key 拉取该厂商的模型列表">
                      {modelIdBusy ? '获取中' : '获取'}
                    </Button>
                  </div>
                </div>
              </div>
              <label className="field"><span>Base URL *</span><Input className="input" value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} placeholder="https://api.deepseek.com/v1" /></label>
              <label className="field"><span>API Key {form.id && <em className="hint">留空不修改</em>}</span><Input.Password className="input" value={form.apiKey} onChange={(e) => setForm({ ...form, apiKey: e.target.value })} placeholder="sk-..." /></label>
              <div className="form-row"><div><div className="k">支持 function calling{form.canTools === false ? <em className="hint">该厂商不支持</em> : null}</div></div><Switch size="small" checked={form.tools} disabled={form.canTools === false} onChange={(checked) => setForm({ ...form, tools: checked })} /></div>
              <div className="form-row"><div><div className="k">支持流式输出{form.canStream === false ? <em className="hint">该厂商不支持</em> : null}</div></div><Switch size="small" checked={form.stream} disabled={form.canStream === false} onChange={(checked) => setForm({ ...form, stream: checked })} /></div>
            </div>
            <div className="sheet-foot">
              <Button className="btn" onClick={() => setForm(null)}>取消</Button>
              <Button type="primary" className="btn primary" disabled={busy} onClick={() => void saveModel()}>保存</Button>
            </div>
          </div>
        </div>
      )}

      {kbManageOpen && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setKbManageOpen(false); }}>
          <div className="sheet kb-manage-sheet">
            <div className="sheet-head">
              <h3>知识库</h3>
              <p>启用后才会出现在智能体绑定里；可以新建和删除 RAGFlow 数据集。</p>
            </div>
            <div className="sheet-body">
              <div className="kb-create-row">
                <Input
                  className="input"
                  value={newKbName}
                  onChange={(e) => setNewKbName(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') void createKb(); }}
                  placeholder="新建知识库名称"
                />
                <Button type="primary" className="btn primary" disabled={!newKbName.trim() || kbCreateBusy} onClick={() => void createKb()}>
                  {kbCreateBusy ? '新建中…' : '新建'}
                </Button>
              </div>

              <div className="kb-list" style={{ marginTop: 12 }}>
                {kbs.length === 0 && (
                  <div className="kb-empty">
                    {kbStatus?.configured ? '没有读到数据集' : '先填 API Key 再连接'}
                  </div>
                )}
                {kbs.map((k) => (
                  <div
                    key={k.id}
                    className={`kb-item ${k.enabled ? 'sel' : ''}`}
                    role="button"
                    tabIndex={0}
                    onClick={async () => {
                      const next = kbs.map((x) => (x.id === k.id ? { ...x, enabled: !x.enabled } : x));
                      setKbs(next);
                      try {
                        await saveEnabledKbs(next.filter((x) => x.enabled).map((x) => x.id));
                        onKbChanged?.();
                      } catch (e) {
                        onToast(String(e));
                      }
                    }}
                  >
                    <span className="kb-ico">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v18H6.5A2.5 2.5 0 0 1 4 18.5z" /><path d="M8 3v18" /></svg>
                    </span>
                    <span className="kb-meta">
                      <span className="kb-name">{k.name}</span>
                      <span className="kb-sub">{k.description || '—'} · {k.documentCount} 文档 · {k.chunkCount} chunks</span>
                    </span>
                    <Button
                      className="btn"
                      style={{ padding: '2px 8px', marginRight: 8 }}
                      onClick={(e) => { e.stopPropagation(); void openDocs(k); }}
                    >
                      文件
                    </Button>
                    <Button danger
                      className="btn danger"
                      style={{ padding: '2px 8px', marginRight: 8 }}
                      onClick={(e) => { e.stopPropagation(); confirmDeleteKb(k); }}
                    >
                      删除
                    </Button>
                    <span className="tick">{k.enabled ? '✓' : ''}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="sheet-foot">
              <Button type="primary" className="btn primary" onClick={() => setKbManageOpen(false)}>完成</Button>
            </div>
          </div>
        </div>
      )}

      {docKb && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setDocKb(null); }}>
          <div className="sheet">
            <div className="sheet-head">
              <h3>{docKb.name} · 文件</h3>
              <p>上传后自动解析；解析状态和分块数会在这里显示。</p>
            </div>
            <div className="sheet-body">
              <div className="settings-actions">
                <input
                  ref={docFileRef}
                  type="file"
                  multiple
                  style={{ display: 'none' }}
                  onChange={(e) => void uploadDocs(e.target.files)}
                />
                <Button type="primary" className="btn primary" disabled={docBusy} onClick={() => docFileRef.current?.click()}>
                  {docBusy ? '处理中…' : '上传文件'}
                </Button>
                <Button className="btn" disabled={docsBusy} onClick={() => void refreshDocs(docKb.id)}>
                  {docsBusy ? '读取中…' : '刷新'}
                </Button>
                <span className="sub" style={{ margin: 0 }}>{docs.length} 个文件</span>
              </div>

              {docs.length === 0 ? (
                <div className="kb-empty">{docsBusy ? '读取中…' : '还没有文件，点「上传文件」添加'}</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 12, maxHeight: '52vh', overflow: 'auto' }}>
                  {docs.map((d) => {
                    const status = d.status === 3
                      ? { label: '已完成', color: '#22c55e' }
                      : d.status === 1
                        ? { label: `解析中 ${Math.round((d.progress || 0) * 100)}%`, color: '#f59e0b' }
                        : d.status === 4
                          ? { label: '解析失败', color: '#ef4444' }
                          : d.status === 2
                            ? { label: '已取消', color: '#8b93a6' }
                            : { label: '待解析', color: '#8b93a6' };
                    const size = d.size > 1024 * 1024
                      ? `${(d.size / 1024 / 1024).toFixed(1)} MB`
                      : `${Math.max(1, Math.round(d.size / 1024))} KB`;
                    return (
                      <div
                        key={d.id}
                        role="button"
                        tabIndex={0}
                        style={{
                          display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px',
                          border: '1px solid rgba(127,127,127,0.25)', borderRadius: 8, cursor: 'pointer',
                        }}
                        onClick={() => void openChunks(d)}
                        title="点击查看分块"
                      >
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={d.name}>{d.name}</div>
                          <div className="sub" style={{ margin: '2px 0 0', fontSize: 12 }}>
                            {size} · <span style={{ color: status.color }}>{status.label}</span>
                            {d.status === 3 ? ` · ${d.chunks} chunks` : ''}
                            {d.status === 4 && d.error ? ` · ${d.error.slice(0, 60)}` : ''}
                            {d.status === 3 ? ' · 点击查看分块' : ''}
                          </div>
                        </div>
                        <Button
                          className="btn"
                          disabled={docBusy}
                          onClick={(e) => {
                            e.stopPropagation();
                            void removeDoc(d);
                          }}
                        >
                          删除
                        </Button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
            <div className="sheet-foot">
              <Button className="btn" onClick={() => setDocKb(null)}>关闭</Button>
            </div>
          </div>
        </div>
      )}

      {chunkDoc && (
        <div
          className="overlay"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setChunkDoc(null);
              setEditingChunk(null);
            }
          }}
        >
          <div className="sheet">
            <div className="sheet-head">
              <h3>{chunkDoc.name} · 分块</h3>
              <p>{chunks.length} 个分块 · 点「编辑」修改内容和关键词，保存后立即生效。</p>
            </div>
            <div className="sheet-body">
              <div className="settings-actions">
                <Button className="btn" disabled={chunksBusy} onClick={() => void refreshChunks(chunkDoc.id)}>
                  {chunksBusy ? '读取中…' : '刷新'}
                </Button>
              </div>

              {chunks.length === 0 ? (
                <div className="kb-empty">{chunksBusy ? '读取中…' : '没有分块（文档可能还没解析完）'}</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 12, maxHeight: '56vh', overflow: 'auto' }}>
                  {chunks.map((c, idx) => (
                    <div key={c.id} style={{ border: '1px solid rgba(127,127,127,0.25)', borderRadius: 8, padding: '8px 10px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                        <b>#{idx + 1}</b>
                        <span className="sub" style={{ margin: 0, fontSize: 12 }}>
                          {c.tokens} tokens
                          {c.keywords.length ? ` · ${c.keywords.join('，')}` : ''}
                          {c.available ? '' : ' · 已禁用'}
                        </span>
                        <Button className="btn" style={{ marginLeft: 'auto' }} onClick={() => startEditChunk(c)}>
                          {editingChunk?.id === c.id ? '编辑中' : '编辑'}
                        </Button>
                      </div>
                      {editingChunk?.id === c.id ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                          <Input.TextArea
                            className="input"
                            rows={8}
                            value={editContent}
                            onChange={(e) => setEditContent(e.target.value)}
                            style={{ resize: 'vertical' }}
                          />
                          <Input
                            className="input"
                            value={editKeywords}
                            onChange={(e) => setEditKeywords(e.target.value)}
                            placeholder="关键词（逗号分隔，可留空）"
                          />
                          <div className="settings-actions" style={{ marginTop: 0 }}>
                            <Button type="primary" className="btn primary" disabled={chunkBusy} onClick={() => void saveChunk()}>
                              {chunkBusy ? '保存中…' : '保存'}
                            </Button>
                            <Button className="btn" disabled={chunkBusy} onClick={() => setEditingChunk(null)}>取消</Button>
                          </div>
                        </div>
                      ) : (
                        <div style={{ whiteSpace: 'pre-wrap', fontSize: 13, lineHeight: 1.6, maxHeight: 180, overflow: 'auto' }}>
                          {c.content}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="sheet-foot">
              <Button className="btn" onClick={() => { setChunkDoc(null); setEditingChunk(null); }}>返回文件</Button>
            </div>
          </div>
        </div>
      )}
    </div>
    </AntdThemeProvider>
  );
}
