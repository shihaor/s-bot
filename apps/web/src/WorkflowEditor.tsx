import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addEdge,
  Background,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge,
  type Node,
} from '@xyflow/react';
import dagre from 'dagre';
import { Button, Checkbox, Form, Input, InputNumber, Select, Space, Tooltip } from 'antd';
import '@xyflow/react/dist/style.css';
import type { Agent, GroupWorkflow, WorkflowEdge, WorkflowNode, WorkflowWhen } from '@sbot/shared';

const WHEN_LABEL: Record<WorkflowWhen, string> = {
  always: '',
  pass: '通过',
  changes: '要改',
  timeout: '超时',
};

function WfNode({ data, selected }: { data: any; selected?: boolean }) {
  const names: string[] = Array.isArray(data.agentNames) && data.agentNames.length
    ? data.agentNames
    : (data.agentName ? [data.agentName] : []);
  return (
    <div className={`wf-node ${data.kind} ${selected ? 'sel' : ''}`}>
      <Handle type="target" position={Position.Left} />
      <div className="wf-node-kicker">{data.kicker}</div>
      <div className="wf-node-label">{data.label}</div>
      {names.length > 0 && <div className="wf-node-sub">{names.join('、')}</div>}
      {data.withHuman && <div className="wf-node-sub wf-node-human">+ 真人</div>}
      {data.kind === 'parallel' && (
        <div className="wf-node-sub">{(Array.isArray(data.children) ? data.children : []).length} 个子任务</div>
      )}
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

const nodeTypes = { wf: WfNode };

interface Props {
  graph: GroupWorkflow;
  agents: Agent[];
  onClose: () => void;
  onSave: (graph: GroupWorkflow) => void;
}

export default function WorkflowEditor({ graph, agents, onClose, onSave }: Props) {
  const [nodes, setNodes, onNodesChange] = useNodesState<any>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<any>([]);
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [addAgentId, setAddAgentId] = useState(agents[0]?.id ?? '');
  const rfRef = useRef<any>(null);

  function layoutNodes(ns: any[], es: any[]): any[] {
    const g = new dagre.graphlib.Graph();
    g.setDefaultEdgeLabel(() => ({}));
    g.setGraph({ rankdir: 'LR', nodesep: 46, ranksep: 110, marginx: 20, marginy: 20 });
    ns.forEach((n) => g.setNode(n.id, { width: 190, height: 72 }));
    es.forEach((e) => g.setEdge(e.source, e.target));
    dagre.layout(g);
    return ns.map((n) => {
      const pos = g.node(n.id);
      return pos ? { ...n, position: { x: pos.x - 95, y: pos.y - 36 } } : n;
    });
  }

  useEffect(() => {
    let rfNodes: Node[] = graph.nodes.map((n) => {
      const ids = (n.agentIds && n.agentIds.length ? n.agentIds : (n.agentId ? [n.agentId] : [])) as string[];
      const names = ids.map((id) => agents.find((a) => a.id === id)?.name ?? '未绑定');
      return {
        id: n.id,
        type: 'wf',
        position: { x: n.x ?? 0, y: n.y ?? 0 },
        data: {
          label: n.label,
          kind: n.type,
          agentId: ids[0] ?? null,
          agentIds: ids,
          agentName: names[0] ?? '',
          agentNames: names,
          withHuman: !!n.withHuman,
          prompt: n.prompt ?? '',
          producesVerdict: !!n.producesVerdict,
          children: n.children ?? [],
          kicker: n.type === 'start' ? '开始' : n.type === 'end' ? '结束' : n.type === 'human' ? '真人确认' : n.type === 'parallel' ? '并行' : n.type === 'accept' ? '验收' : '智能体',
        },
      };
    });
    const rfEdges: Edge[] = graph.edges.map((e) => ({
      id: e.id,
      source: e.from,
      target: e.to,
      type: 'smoothstep',
      label: e.when && e.when !== 'always' ? (e.label || WHEN_LABEL[e.when]) : (e.label ?? ''),
      markerEnd: { type: MarkerType.ArrowClosed },
      data: { when: e.when ?? 'always', maxLoops: e.maxLoops ?? 0 },
    }));

    // 对话式生成的图没有坐标，或都堆在 (0,0)，这里自动排布
    const needLayout = rfNodes.some((n) => n.position.x === undefined || n.position.y === undefined)
      || rfNodes.every((n) => (n.position.x === 0 && n.position.y === 0));
    if (needLayout && rfNodes.length) rfNodes = layoutNodes(rfNodes, rfEdges);

    setNodes(rfNodes);
    setEdges(rfEdges);
    setSelectedNode(null);
    setSelectedEdge(null);
    setError('');

    const timer = window.setTimeout(() => {
      rfRef.current?.fitView?.({ padding: 0.18 });
    }, 160);
    return () => window.clearTimeout(timer);
  }, [graph]);

  function layout(ns = nodes, es = edges) {
    setNodes(layoutNodes(ns, es));
  }

  const onConnect = useCallback(
    (c: Connection) => {
      if (!c.source || !c.target) return;
      setEdges((prev) => addEdge({
        ...c,
        id: `e_${Date.now().toString(36)}`,
        type: 'smoothstep',
        label: '',
        markerEnd: { type: MarkerType.ArrowClosed },
        data: { when: 'always', maxLoops: 0 },
      }, prev));
    },
    [setEdges],
  );

  const current = useMemo(() => nodes.find((n) => n.id === selectedNode) ?? null, [nodes, selectedNode]);
  const currentEdge = useMemo(() => edges.find((e) => e.id === selectedEdge) ?? null, [edges, selectedEdge]);

  function patchNode(patch: Record<string, unknown>) {
    if (!selectedNode) return;
    setNodes((prev) => prev.map((n) => (n.id === selectedNode ? { ...n, data: { ...n.data, ...patch } } : n)));
  }

  function patchEdge(patch: Record<string, unknown>) {
    if (!selectedEdge) return;
    setEdges((prev) => prev.map((e) => (e.id === selectedEdge ? { ...e, data: { ...e.data, ...patch } } : e)));
  }

  /** 节点当前绑定的智能体 id 列表（兼容旧的单 agentId 字段） */
  function nodeAgentIds(d: any): string[] {
    return Array.isArray(d.agentIds) && d.agentIds.length ? d.agentIds : (d.agentId ? [d.agentId] : []);
  }

  function toggleNodeAgent(agentId: string) {
    if (!current) return;
    const cur = nodeAgentIds(current.data);
    const next = cur.includes(agentId) ? cur.filter((x) => x !== agentId) : [...cur, agentId];
    const names = next.map((id) => agents.find((a) => a.id === id)?.name ?? '未绑定');
    patchNode({ agentIds: next, agentId: next[0] ?? null, agentName: names[0] ?? '', agentNames: names });
  }

  function removeSelected() {
    if (selectedNode) {
      const n = nodes.find((x) => x.id === selectedNode);
      if (n && (n.data.kind === 'start' || n.data.kind === 'end')) {
        setError('开始/结束节点不能删除');
        return;
      }
      setNodes((prev) => prev.filter((x) => x.id !== selectedNode));
      setEdges((prev) => prev.filter((e) => e.source !== selectedNode && e.target !== selectedNode));
      setSelectedNode(null);
    } else if (selectedEdge) {
      setEdges((prev) => prev.filter((e) => e.id !== selectedEdge));
      setSelectedEdge(null);
    }
  }

  function addNode(kind: 'agent' | 'human' | 'end' | 'accept' | 'parallel') {
    const id = `n_${Date.now().toString(36)}`;
    const agent = agents.find((a) => a.id === addAgentId);
    const data = kind === 'agent'
      ? { label: '新的发言', kind, agentId: agent?.id ?? null, agentIds: agent ? [agent.id] : [], agentName: agent?.name ?? '未绑定', agentNames: agent ? [agent.name] : [], withHuman: false, prompt: '', producesVerdict: false, kicker: '智能体' }
      : kind === 'accept'
        ? { label: '验收产物', kind, agentId: agent?.id ?? null, agentIds: agent ? [agent.id] : [], agentName: agent?.name ?? '未绑定', agentNames: agent ? [agent.name] : [], withHuman: false, prompt: '', producesVerdict: true, kicker: '验收' }
        : kind === 'parallel'
          ? { label: '并行实施', kind, children: [], kicker: '并行' }
          : { label: kind === 'human' ? '真人确认' : '结束', kind, prompt: '', kicker: kind === 'human' ? '真人确认' : '结束' };
    setNodes((prev) => [...prev, {
      id,
      type: 'wf',
      position: { x: 120 + prev.length * 40, y: 120 + prev.length * 30 },
      data,
    }]);
    setSelectedNode(id);
  }

  function save() {
    const starts = nodes.filter((n) => n.data.kind === 'start');
    const ends = nodes.filter((n) => n.data.kind === 'end');
    if (starts.length !== 1) return setError('需要有且只有一个开始节点');
    if (!ends.length) return setError('至少需要一个结束节点');
    const bad = nodes.find((n) => (n.data.kind === 'agent' || n.data.kind === 'accept') && !(Array.isArray(n.data.agentIds) && n.data.agentIds.length) && !n.data.agentId);
    if (bad) return setError(`节点「${String(bad.data.label ?? '')}」还没有绑定智能体`);
    const badParallel = nodes.find((n) => n.data.kind === 'parallel' && (!Array.isArray(n.data.children) || !n.data.children.length));
    if (badParallel) return setError(`并行节点「${String(badParallel.data.label ?? '')}」还没有子任务`);
    const ids = new Set(nodes.map((n) => n.id));
    const badEdge = edges.find((e) => !ids.has(e.source) || !ids.has(e.target));
    if (badEdge) return setError('有连线指向不存在的节点');

    const out: GroupWorkflow = {
      version: graph.version,
      enabled: true,
      maxLoops: graph.maxLoops || 3,
      nodes: nodes.map<WorkflowNode>((n) => {
        const ids = (Array.isArray(n.data.agentIds) && n.data.agentIds.length ? n.data.agentIds : (n.data.agentId ? [n.data.agentId] : [])) as string[];
        return {
          id: n.id,
          type: n.data.kind,
          label: String(n.data.label ?? ''),
          agentId: ids[0] ?? undefined,
          agentIds: ids.length > 1 ? ids : undefined,
          withHuman: (n.data.kind === 'agent' || n.data.kind === 'accept') ? !!n.data.withHuman : undefined,
          prompt: n.data.prompt ?? undefined,
          producesVerdict: !!n.data.producesVerdict,
          children: n.data.kind === 'parallel' ? (Array.isArray(n.data.children) ? n.data.children : []) : undefined,
          x: Math.round(n.position.x),
          y: Math.round(n.position.y),
        };
      }),
      edges: edges.map<WorkflowEdge>((e) => ({
        id: e.id,
        from: e.source,
        to: e.target,
        when: (e.data?.when as WorkflowWhen) ?? 'always',
        label: typeof e.label === 'string' ? e.label : undefined,
        maxLoops: Number(e.data?.maxLoops ?? 0) || undefined,
      })),
    };
    setError('');
    onSave(out);
  }

  return (
    <div className="wf-editor">
      <div className="wf-editor-head">
        <div>
          <h3>聊天逻辑</h3>
          <p>这张图决定群里谁在什么时候说话。改完点保存，下一轮生效。</p>
        </div>
        <div className="wf-editor-actions">
          <Space size={8}>
            <Tooltip title="根据连线重新排列节点位置">
              <Button onClick={() => layout()}>自动布局</Button>
            </Tooltip>
            <Button onClick={onClose}>取消</Button>
            <Tooltip title="保存后下一轮对话生效">
              <Button type="primary" onClick={save}>保存</Button>
            </Tooltip>
          </Space>
        </div>
      </div>

      <div className="wf-editor-body">
        <div className="wf-canvas">
          <div className="wf-toolbar">
            <Select
              style={{ width: 220 }}
              value={addAgentId || undefined}
              placeholder="选择智能体"
              onChange={(v) => setAddAgentId(v)}
              options={agents.map((a) => ({ value: a.id, label: `${a.name} · ${a.role}` }))}
            />
            <Space size={6} wrap>
              <Button size="small" onClick={() => addNode('agent')}>+ 发言</Button>
              <Button size="small" onClick={() => addNode('parallel')}>+ 并行</Button>
              <Button size="small" onClick={() => addNode('accept')}>+ 验收</Button>
              <Button size="small" onClick={() => addNode('human')}>+ 真人确认</Button>
              <Button size="small" onClick={() => addNode('end')}>+ 结束</Button>
              {(selectedNode || selectedEdge) && (
                <Tooltip title="删除选中的节点或连线">
                  <Button size="small" danger onClick={removeSelected}>删除选中</Button>
                </Tooltip>
              )}
            </Space>
            {error && <span className="wf-error">{error}</span>}
          </div>
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onNodeClick={(_, n) => { setSelectedNode(n.id); setSelectedEdge(null); }}
            onEdgeClick={(_, e) => { setSelectedEdge(e.id); setSelectedNode(null); }}
            onInit={(instance) => { rfRef.current = instance; setTimeout(() => instance.fitView({ padding: 0.18 }), 80); }}
            fitView
            proOptions={{ hideAttribution: true }}
          >
            <Background gap={18} size={1} color="#202833" />
            <Controls />
          </ReactFlow>
        </div>

        <aside className="wf-config">
          {!current && !currentEdge && <div className="wf-config-empty">选中一个节点或连线来编辑</div>}

          {current && (
            <Form layout="vertical" size="small" component="div">
              <div className="wf-config-title">{current.data.kicker}</div>
              <Form.Item label="名称" style={{ marginBottom: 12 }}>
                <Input value={String(current.data.label ?? '')} onChange={(e) => patchNode({ label: e.target.value })} />
              </Form.Item>
              {current.data.kind === 'agent' && (
                <>
                  <Form.Item label="智能体（可多选，依次发言）" style={{ marginBottom: 12 }}>
                    <div className="wf-agent-check-list">
                      {agents.map((a) => (
                        <Checkbox
                          key={a.id}
                          className="wf-agent-check"
                          checked={nodeAgentIds(current.data).includes(a.id)}
                          onChange={() => toggleNodeAgent(a.id)}
                        >
                          <span>{a.name}</span>
                          <span className="wf-agent-role" style={{ marginLeft: 6 }}>{a.role}</span>
                        </Checkbox>
                      ))}
                    </div>
                  </Form.Item>
                  <Form.Item label="这一步要做什么" style={{ marginBottom: 12 }}>
                    <Input.TextArea rows={4} value={String(current.data.prompt ?? '')} onChange={(e) => patchNode({ prompt: e.target.value })} placeholder="比如：先复述目标和约束，再给方案" />
                  </Form.Item>
                  <Checkbox className="wf-check" checked={!!current.data.producesVerdict} onChange={(e) => patchNode({ producesVerdict: e.target.checked })}>
                    这一步会给出 pass / changes 结论（用于分支）
                  </Checkbox>
                  <Checkbox className="wf-check" checked={!!current.data.withHuman} onChange={(e) => patchNode({ withHuman: e.target.checked })}>
                    这个节点还需要真人拍板（智能体说完后暂停，等群里真人确认）
                  </Checkbox>
                </>
              )}
              {current.data.kind === 'accept' && (
                <>
                  <Form.Item label="验收智能体（可多选，依次验收）" style={{ marginBottom: 12 }}>
                    <div className="wf-agent-check-list">
                      {agents.map((a) => (
                        <Checkbox
                          key={a.id}
                          className="wf-agent-check"
                          checked={nodeAgentIds(current.data).includes(a.id)}
                          onChange={() => toggleNodeAgent(a.id)}
                        >
                          <span>{a.name}</span>
                          <span className="wf-agent-role" style={{ marginLeft: 6 }}>{a.role}</span>
                        </Checkbox>
                      ))}
                    </div>
                  </Form.Item>
                  <Form.Item label="验收要求" style={{ marginBottom: 12 }}>
                    <Input.TextArea rows={3} value={String(current.data.prompt ?? '')} onChange={(e) => patchNode({ prompt: e.target.value })} placeholder="对照需求验收工作区里的产物" />
                  </Form.Item>
                  <Checkbox className="wf-check" checked={!!current.data.withHuman} onChange={(e) => patchNode({ withHuman: e.target.checked })}>
                    验收后还需要真人拍板
                  </Checkbox>
                  <p className="wf-hint">会读取前面智能体落地的工作区文件，对照需求给「通过 / 要改」。</p>
                </>
              )}
              {current.data.kind === 'parallel' && (
                <>
                  <div className="wf-parallel-head">
                    <span>子任务（同时执行）</span>
                    <Button size="small" onClick={() => {
                      const children = Array.isArray(current.data.children) ? [...current.data.children] : [];
                      const childAgent = agents.find((a) => a.id === addAgentId);
                      children.push({ id: `c_${Date.now().toString(36)}`, agentId: childAgent?.id ?? '', label: childAgent?.name ?? '子任务', prompt: '' });
                      patchNode({ children });
                    }}>+ 添加</Button>
                  </div>
                  {(Array.isArray(current.data.children) ? current.data.children : []).map((c: any, i: number) => (
                    <div key={c.id} className="wf-child">
                      <Select
                        style={{ width: '100%' }}
                        value={c.agentId ?? ''}
                        placeholder="未绑定"
                        onChange={(v) => {
                          const children = [...(current.data.children ?? [])];
                          children[i] = { ...children[i], agentId: v };
                          patchNode({ children });
                        }}
                        options={[
                          { value: '', label: '未绑定' },
                          ...agents.map((a) => ({ value: a.id, label: `${a.name} · ${a.role}` })),
                        ]}
                      />
                      <Input value={c.label ?? ''} placeholder="任务名" onChange={(e) => {
                        const children = [...(current.data.children ?? [])];
                        children[i] = { ...children[i], label: e.target.value };
                        patchNode({ children });
                      }} />
                      <Input.TextArea rows={2} value={c.prompt ?? ''} placeholder="这一步要做什么" onChange={(e) => {
                        const children = [...(current.data.children ?? [])];
                        children[i] = { ...children[i], prompt: e.target.value };
                        patchNode({ children });
                      }} />
                      <Button size="small" danger onClick={() => {
                        const children = (current.data.children ?? []).filter((_: any, j: number) => j !== i);
                        patchNode({ children });
                      }}>删除</Button>
                    </div>
                  ))}
                </>
              )}
              {current.data.kind === 'human' && <p className="wf-hint">走到这里会暂停，等群里真人点「通过 / 要改」；120 秒不处理按超时走。</p>}
            </Form>
          )}

          {currentEdge && (
            <Form layout="vertical" size="small" component="div">
              <div className="wf-config-title">连线</div>
              <Form.Item label="什么时候走这条线" style={{ marginBottom: 12 }}>
                <Select
                  style={{ width: '100%' }}
                  value={String(currentEdge.data?.when ?? 'always')}
                  onChange={(v) => {
                    const when = v as WorkflowWhen;
                    patchEdge({ when });
                    setEdges((prev) => prev.map((x) => (x.id === currentEdge.id ? { ...x, label: when === 'always' ? '' : WHEN_LABEL[when] } : x)));
                  }}
                  options={[
                    { value: 'always', label: '总是' },
                    { value: 'pass', label: '通过（pass）' },
                    { value: 'changes', label: '要改（changes）' },
                    { value: 'timeout', label: '超时' },
                  ]}
                />
              </Form.Item>
              <Form.Item label="最多走几次（0 = 不限）" style={{ marginBottom: 12 }}>
                <InputNumber
                  min={0}
                  style={{ width: '100%' }}
                  value={Number(currentEdge.data?.maxLoops ?? 0)}
                  onChange={(v) => patchEdge({ maxLoops: Number(v ?? 0) })}
                />
              </Form.Item>
            </Form>
          )}
        </aside>
      </div>
    </div>
  );
}

function labelText(v: unknown): string {
  return String(v ?? '');
}
