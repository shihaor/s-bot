import type { EfficiencyScores } from './api';

export const DIMS: Array<{ key: keyof EfficiencyScores; label: string; weight: number; color: string; desc: string }> = [
  { key: 'understanding', label: '需求理解', weight: 20, color: '#5b8cff', desc: '是否准确拆解目标、约束与验收标准' },
  { key: 'coding', label: '代码实现', weight: 25, color: '#3ddc97', desc: '改动正确性、可维护性与规范符合度' },
  { key: 'context', label: '上下文理解', weight: 15, color: '#b38cff', desc: '是否读取足够上下文并避免重复/遗漏' },
  { key: 'exception', label: '异常处理', weight: 15, color: '#f5a524', desc: '边界条件、错误恢复与回滚考虑' },
  { key: 'testing', label: '测试执行', weight: 15, color: '#46c8e8', desc: '是否主动运行测试/校验并覆盖关键路径' },
  { key: 'tools', label: '工具使用', weight: 10, color: '#f26d6d', desc: '工具选择、参数与调用链是否高效准确' },
];

export interface EfficiencyCardAgent {
  name: string;
  role?: string;
  color?: string;
  initial?: string;
  avatar?: string;
  scores?: Partial<EfficiencyScores> | null;
  composite?: number | null;
  status?: string;
  statusKey?: string;
  tasks?: number;
  avgDurationText?: string;
  savedHours?: number;
}

function statusClass(key?: string): string {
  return key === 'excellent' ? 'excellent' : key === 'good' ? 'good' : 'optimize';
}

/** 把不同来源（本机效能中心 / 技术组件中心上报）的效能数据整理成卡片可用的结构 */
export function normalizeEfficiencyCard(value: unknown): EfficiencyCardAgent | null {
  if (!value) return null;
  let raw: unknown = value;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch { return null; }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const v = raw as Record<string, unknown>;
  if (typeof v.name !== 'string' || !v.name.trim()) return null;
  if (typeof v.composite !== 'number' || !Number.isFinite(v.composite)) return null;
  if (!v.scores || typeof v.scores !== 'object' || Array.isArray(v.scores)) return null;
  return {
    name: v.name,
    role: typeof v.role === 'string' ? v.role : '',
    color: typeof v.color === 'string' && v.color ? v.color : '#5B8CFF',
    initial: typeof v.initial === 'string' && v.initial ? v.initial : v.name.trim().slice(0, 1),
    avatar: typeof v.avatar === 'string' ? v.avatar : '',
    scores: v.scores as Partial<EfficiencyScores>,
    composite: v.composite,
    status: typeof v.status === 'string' ? v.status : '',
    statusKey: typeof v.statusKey === 'string' ? v.statusKey : '',
    tasks: typeof v.tasks === 'number' && Number.isFinite(v.tasks) ? v.tasks : 0,
    avgDurationText: typeof v.avgDurationText === 'string' ? v.avgDurationText : '',
    savedHours: typeof v.savedHours === 'number' && Number.isFinite(v.savedHours) ? v.savedHours : 0,
  };
}

interface Props {
  agent: EfficiencyCardAgent;
}

/** 智能体效能分享卡片：效能中心预览与云端终端智能体详情共用 */
export function EfficiencyShareCard({ agent }: Props) {
  const color = agent.color || '#5B8CFF';
  const scores = agent.scores ?? {};
  const composite = Number.isFinite(agent.composite) ? Number(agent.composite) : 0;
  const statusKey = agent.statusKey || 'optimize';
  const status = agent.status || (statusKey === 'excellent' ? '优秀' : statusKey === 'good' ? '良好' : '需要优化');
  const tasks = Number.isFinite(agent.tasks) ? Number(agent.tasks) : 0;
  const savedHours = Number.isFinite(agent.savedHours) ? Number(agent.savedHours) : 0;
  return (
    <div className="eff-share-card">
      <div className="eff-sc-top">
        <div className={`av${agent.avatar ? ' has-img' : ''}`} style={{ width: 40, height: 40, flexBasis: 40, fontSize: 15, background: `${color}22`, border: `2px solid ${color}`, color }}>
          {agent.avatar ? <img className="av-img" src={agent.avatar} alt="" draggable={false} /> : (agent.initial || agent.name.slice(0, 1))}
        </div>
        <div><h4>{agent.name} <span className={`eff-status ${statusClass(statusKey)}`}>{status}</span></h4><div className="eff-sc-role">{agent.role || '智能体'}</div></div>
        <div className="eff-sc-score"><b>{composite.toFixed(1)}</b><span>综合分</span></div>
      </div>
      <div className="eff-sc-grid">
        {DIMS.map((d) => {
          const score = Number(scores[d.key]) || 0;
          return (
            <div key={d.key} className="eff-share-dim">
              <div className="row"><span>{d.label}</span><b>{score}</b></div>
              <div className="tr"><i style={{ width: `${score}%` }} /></div>
            </div>
          );
        })}
      </div>
      <div className="eff-sc-foot">
        <span>任务 {tasks} 个 · 平均 {agent.avgDurationText || '—'}</span>
        <span>节省工时 ≈ {savedHours.toFixed(1)}h · 团队可见</span>
      </div>
    </div>
  );
}
