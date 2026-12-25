/** 任务主类型：效能中心统计 / 同步到技术组件中心共用同一套分类 */
export const TASK_CATEGORIES = ['代码开发', '代码审查', '测试验证', '方案与文档', '数据分析', '运维与其他'] as const;
export type TaskCategory = (typeof TASK_CATEGORIES)[number];

/** 人工基线（小时/任务）：用于估算节省工时，界面统一带 ≈ 前缀 */
export const CATEGORY_BASELINE_HOURS: Record<TaskCategory, number> = {
  代码开发: 2.0,
  代码审查: 1.0,
  测试验证: 1.2,
  方案与文档: 0.8,
  数据分析: 1.4,
  运维与其他: 0.7,
};

const RULES: Array<{ category: TaskCategory; re: RegExp }> = [
  { category: '测试验证', re: /(测试|用例|回归|验收|pytest|junit|jmeter|压测|selenium|playwright|test)/i },
  { category: '代码审查', re: /(审查|评审|review|code review|diff|mr\b|merge request|安全扫描|静态扫描)/i },
  { category: '代码开发', re: /(开发|实现|修复|bug|重构|接口|代码|函数|组件|前端|后端|页面|脚本|sql|java|typescript|javascript|python|golang|rust|feature|fix)/i },
  { category: '数据分析', re: /(分析|统计|报表|指标|口径|数据核查|sql 分析|图表|dashboard|数据)/i },
  { category: '方案与文档', re: /(方案|文档|设计|调研|手册|报告|说明|规范|架构|计划|总结|prd|readme|docs)/i },
  { category: '运维与其他', re: /(部署|发布|运维|巡检|监控|日志|服务器|ssh|docker|k8s|健康检查|环境)/i },
];

/** 根据任务标题 / 描述 / 来源推断主类型；无法判断时归入运维与其他 */
export function inferTaskCategory(title: string, description = '', source = ''): TaskCategory {
  const text = `${title ?? ''} ${description ?? ''} ${source === 'gitlab' ? '代码审查' : ''} ${source === 'center' ? '' : ''}`.trim();
  for (const rule of RULES) {
    if (rule.re.test(text)) return rule.category;
  }
  return '运维与其他';
}

export function normalizeTaskCategory(raw: unknown, title = '', description = '', source = ''): TaskCategory {
  const v = String(raw ?? '').trim();
  if ((TASK_CATEGORIES as readonly string[]).includes(v)) return v as TaskCategory;
  return inferTaskCategory(title, description, source);
}
