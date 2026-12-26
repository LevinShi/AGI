export const PROVIDERS = [
  { id: 'chatgpt', name: 'ChatGPT', mark: 'G', scope: 'Codex / Work', url: 'https://chatgpt.com/', connector: 'codex' },
  { id: 'cursor', name: 'Grokbuild', mark: 'G', scope: '个人订阅', url: 'https://cursor.com/dashboard', connector: 'cursor' },
  { id: 'muse', name: 'Muse', mark: 'Mu', scope: '个人 AI 助手', url: 'https://muse.ai/', connector: 'muse' },
  { id: 'grokbot', name: 'Grokbot', mark: 'X', scope: '通过 Grokbuild 账户读取', url: 'https://x.ai/bot', connector: 'grokbot' },
  { id: 'zcode', name: 'ZCode', mark: 'Z', scope: '智谱', url: 'https://bigmodel.cn/coding-plan/personal/usage', connector: 'zcode' },
  { id: 'kimi', name: 'Kimi', mark: 'K', scope: '综合会员 · Code / Work', url: 'https://www.kimi.com/', connector: 'kimi' },
  { id: 'youmind', name: 'YouMind', mark: 'Y', scope: '创作会员', url: 'https://youmind.com/', connector: 'youmind' },
  { id: 'minimax', name: 'MiniMax', mark: 'M', scope: 'Token / M Plan', url: 'https://platform.minimaxi.com/subscribe/coding-plan', connector: 'minimax' },
  { id: 'gemini', connector: 'gemini', name: 'Gemini Jio', mark: 'Ge', scope: 'Jio Google AI Pro · Chrome', url: 'https://gemini.google.com/usage' },
  { id: 'geminipro', connector: 'geminipro', name: 'Gemini Pro', mark: 'Ge', scope: '付费 Google AI Pro · Tabbit', url: 'https://gemini.google.com/usage' },
  { id: 'antigravity', connector:'antigravity', name: 'Antigravity', mark: 'Ag', scope: 'Gemini Pro · Gemini / Claude 与 GPT', url: 'https://antigravity.google/docs/models' },
  { id: 'cola', name: 'Cola', mark: 'Co', scope: 'ColaOS 会员及积分', url: 'https://docs.colaos.ai/zh/docs/account-subscription-and-models/', connector: 'cola' },
  { id: 'devin', name:'Devin', mark:'De', scope:'个人订阅', url:'https://app.devin.ai/settings/usage', connector:'devin' },
  { id: 'cue', connector:'cue', name:'Cue', mark:'Cu', scope:'Cue · 每周用量', url:'https://cue.im/' },
  { id: 'hark', connector:'hark', name:'Hark', mark:'Ha', scope:'Hark · 日及月额度', url:'https://hark.com/settings/billing' },
  { id: 'claude', name: 'Claude', mark: 'A', scope: '扩展账户', url: 'https://claude.ai/' },
  { id: 'custom', name: '自定义项目', scope: '手动记录' },
  { id: 'opencode', name: 'OpenCode Go', mark: 'O', scope: '扩展账户', url: 'https://opencode.ai/' }
];
export const providerVisible = id => !PROVIDERS.find(p => p.id === id)?.hidden;
export const WINDOWS = [{ id: 'h5', label: '5 小时' }, { id: 'week', label: '周' }, { id: 'month', label: '月' }];
export const QUOTA_GROUPS = [
  {id:'claude', label:'Claude 组', providers:['devin','cola','cursor','antigravity']},
  {id:'pa', label:'PA 组', providers:['muse','grokbot','cue','hark']},
  {id:'coding', label:'Coding Plan', providers:['zcode','minimax','chatgpt','geminipro','gemini']}
];
export const quotaGroup = providerId => QUOTA_GROUPS.find(group => group.providers.includes(providerId))?.id || 'other';
export function groupQuotaAccounts(accounts) {
  return [...QUOTA_GROUPS, {id:'other',label:'其他'}]
    .map(group => ({...group, accounts:accounts.filter(account => (account.displayGroup || quotaGroup(account.providerId)) === group.id)}))
    .filter(group => group.accounts.length);
}
// Presentation rows share the underlying account's refresh, history and visibility.
const QUOTA_VIEWS = {
  cursor: [
    {key:'grok', pool:'Cursor Models · Grok', group:'coding', reference:'Grok 4.7 High', pools:['autoPercentUsed']},
    {key:'other', pool:'Other Models', group:'claude', reference:'Opus 5.5 Medium', pools:['apiPercentUsed']}
  ],
  gemini:[{pool:'网页',group:'coding',reference:'Gemini 系列'}],
  geminipro:[{key:'web',pool:'网页',group:'coding',reference:'Gemini 系列'}],
  antigravity:[
    {key:'gemini',pool:'Gemini',group:'coding',reference:'Gemini 系列',pools:['gemini-h5','gemini-week']},
    {key:'claude',pool:'Claude / GPT',group:'claude',reference:'Opus 5.5 Medium',pools:['claude-gpt-h5','claude-gpt-week']}
  ],
  devin:[{key:'devin',pool:'订阅',group:'claude',reference:'Opus 5.5 Medium'}],
  cola:[{key:'cola',pool:'进阶会员卡',group:'claude',reference:'Opus 5.5 Medium'}],
  chatgpt:[{pool:'Codex',group:'coding',reference:'GPT 6 Astra'}],
  zcode:[{pool:'Coding Plan',group:'coding',reference:'GLM 5.3 系列'}],
  minimax:[{pool:'Token Plan',group:'coding',reference:'m3.1 flash'}],
  grokbot:[{product:'Cursor',pool:'Grok Bot',group:'pa',reference:'Grok Bot 系列'}],
  muse:[{pool:'订阅',group:'pa'}], cue:[{pool:'订阅',group:'pa'}], hark:[{pool:'订阅',group:'pa'}],
  youmind:[{pool:'积分'}], kimi:[{pool:'综合会员'}]
};

// A model family can have several time windows. Preserve independent allowances
// belonging to the same product without turning every window into another row.
export function quotaViews(account){
  let views=QUOTA_VIEWS[account.providerId] || [{pool:'订阅'}];
  const pools=account.pools||[];
  if(account.providerId==='chatgpt' && pools.some(p=>p.scope)){
    const names=[...new Set(pools.map(p=>p.scope||p.label||'Codex'))];
    views=names.map(name=>({...views[0],key:name,pool:name,pools:pools.filter(p=>(p.scope||p.label||'Codex')===name).map(p=>p.id)}));
  } else if(account.providerId==='zcode' || account.providerId==='kimi'){
    const extra=pools.filter(p=>account.providerId==='zcode' ? /^mcp/i.test(p.id)||p.label==='MCP' : /^code-|^monthCode$/.test(p.id)||p.label==='Kimi Code');
    if(extra.length){
      const other=pools.filter(p=>!extra.includes(p));
      views=[...(other.length?[{...views[0],pools:other.map(p=>p.id)}]:[]),
        {...views[0],key:account.providerId==='zcode'?'mcp':'code',pool:account.providerId==='zcode'?'MCP':'Kimi Code',pools:extra.map(p=>p.id)}];
    }
  }
  return views.map(view=>{
    const selected=view.pools?pools.filter(p=>view.pools.includes(p.id)):pools;
    const observedAt=account.providerId==='antigravity' && selected.length && Object.hasOwn(selected[0],'observedAt')
      ? selected[0].observedAt : account.observedAt;
    return {...account,observedAt,displayKey:view.key||'',productName:view.product||accountName(account),poolName:view.pool,
    displayGroup:view.group||quotaGroup(account.providerId),referenceModel:view.reference||'',
    pools:selected,
    ...(Array.isArray(account.items)?{items:view.pools?account.items.filter(i=>view.pools.includes(i.pool)):account.items}:{})};
  });
}
export const DEFAULT_ORDER = [...QUOTA_GROUPS.flatMap(group => group.providers), 'kimi', 'youmind', 'claude', 'opencode', 'custom'];
export const MARKS = { chatgpt: 'CG', cursor: 'Cr', kimi: 'Ki', minimax: 'Mx', zcode: 'Z', gemini: 'Ge', grokbot: 'Gr', youmind: 'Ym', muse: 'Mu', claude: 'Cl', opencode: 'Oc' };
export function recommendedOrder(accounts) {
  return [...accounts].sort((a, b) => DEFAULT_ORDER.indexOf(a.providerId) - DEFAULT_ORDER.indexOf(b.providerId));
}
export function reorderAccounts(accounts, ids) {
  if (!Array.isArray(ids) || ids.length !== accounts.length || new Set(ids).size !== accounts.length || ids.some(id => !accounts.some(a => a.id === id))) throw new Error('账户列表已变化，请刷新后重新排序');
  const byId = new Map(accounts.map(a => [a.id, a]));
  return ids.map(id => byId.get(id));
}
export function initialAccounts() {
  return recommendedOrder(PROVIDERS.filter(p => !['claude','opencode','custom'].includes(p.id)).map(p => ({ id: p.id, providerId: p.id, alias: '主账户', plan: '', visible: !['kimi','youmind'].includes(p.id), pinned: ['chatgpt', 'kimi', 'minimax'].includes(p.id), source: 'none', observedAt: null, coverage: { h5: 'unknown', week: 'unknown', month: 'unknown' }, pools: [], connection: { type: 'none', status: 'disconnected' } })));
}

export function accountName(account) {
  return account.providerId === 'custom' ? account.alias : PROVIDERS.find(p => p.id === account.providerId)?.name || account.providerId;
}

// The first line names the data source, the second the prerequisite, the third the recovery step.
export const SOURCE_GUIDES = {
  cue: ['Cue Mac 客户端个人菜单中的每周剩余额度。', '先在 Cue 登录一次。额度刷新会在需要时后台启动 Cue，自动进入每周用量。', '若菜单显示加载失败，点进每周用量，等百分比出现后重试。'],
  hark: ['Hark 网页的 Usage and plan 提供日、月额度。Chat 和 Projects 提供带时间的可见问答，用于文本估算。', '在 Tabbit 登录 Hark 后可关闭用量页和 Hark.app，Quota Desk 刷新时自动读取。网页访问失败时尝试已打开的 Hark 客户端读取额度。', '在 Tabbit 确认 Usage and plan 显示两个周期的额度，并打开 Chat 或 Projects 核对登录账号的历史消息。'],
  devin: ['Devin 的 Usage & Limits 提供套餐、续订日期、日和周额度。', '在 Tabbit 登录 app.devin.ai 的订阅账户。', '在 Usage & Limits 确认当前组织。网页会话可在 All sessions 选择 Origin → Web；费用在 Usage history → Sessions。本地消息见 My Analytics。'],
  chatgpt: ['Codex 客户端的账户额度，主表优先看周额度。', '在这台 Mac 的 Codex 登录对应的 ChatGPT 订阅账号。', '在 Codex 确认当前账户后重试。仅有 ChatGPT 网页登录无法提供这条连接。'],
  cursor: ['Grokbuild 的个人订阅用量，月栏分开显示 Grok 与其他模型。', '在 Tabbit 登录 cursor.com/dashboard 的个人订阅账户。', '在 Tabbit 的 Grokbuild Dashboard 确认当前账号和套餐，然后重试。团队套餐可手动记录。'],
  grokbot: ['与 Grokbuild 账户关联的 Grok Bot 用量。', '在 Tabbit 的 Grokbuild Dashboard 登录绑定 Grok Bot 的账户。', '若 Grokbuild 也提示需登录，先确认 Tabbit 中的 Cursor 网页登录。若只有此行出错，检查该账号是否有 Grok Bot 额度。'],
  zcode: ['智谱个人 Coding Plan 的 5 小时和周额度。', '在 Tabbit 登录智谱开放平台，打开 Coding Plan 的个人用量统计。', '在官网确认 5 小时及周额度的已用积分与总额可见，再点本行刷新。'],
  minimax: ['MiniMax 个人 Token Plan 的 5 小时和周额度。', '打开 MiniMax Code，登录购买套餐的个人账户。', '本机登录有效时可后台读取。提示过期时，打开 MiniMax Code 续期后再刷新。'],
  muse: ['Tabbit 浏览器里 muse.ai 的订阅用量及额外 tokens。', '在 Tabbit 打开 muse.ai，登录后确认能进入账户设置。', '若页面显示 Log in，先在同一个 Tabbit 登录。若能看到用量但刷新失败，按下方错误提示处理。'],
  youmind: ['Tabbit 浏览器里 YouMind 官网的会员积分。', '在 Tabbit 登录 youmind.com，并确认能打开个人会员页。', '在同一个浏览器确认账号和积分可见，再重试。'],
  kimi: ['Kimi 综合会员月度总量，以及 Kimi Code 的周期额度。', '先在 Kimi 官方 Mac 客户端登录。网页回退使用 Tabbit 的 Kimi 登录。', '月度缺失时检查综合会员账号。仅返回 Code 用量时，月栏会显示未知。'],
  gemini: ['Google Chrome 中 Gemini Apps 的「用量上限」，主表优先看周额度。', '在 Chrome 登录 Jio 订阅账号并保持浏览器有窗口。刷新时会临时打开用量页，读完后关闭。', '若有多个 Gemini 账号或浏览器配置，请在 Jio 窗口保留一个对应账号的用量页，以指定读取对象。'],
  'geminipro': ['Tabbit 中付费账号的 Gemini Apps 用量上限。', '在 Tabbit 将付费账号设为 Gemini 的默认登录账号。', '在 Tabbit 打开 Gemini 用量页确认登录和 PRO 标识，再重试。'],
  antigravity: ['Gemini 和 Claude / GPT 各自更新。满额时可能没有倒计时。', '在 Antigravity 登录付费账号。刷新时自动打开 Settings → Usage（旧版 Models），更新两组额度后关闭设置页。', '请确认主窗口可用且 Quota Desk 已获辅助功能权限。正在前台输入时稍后重试。'],
  cola: ['优先读取 Cola 月度通用积分及刷新日，排除 Auto 和永久积分。只有日期时保留客户端日历日期。', '先在 Cola 登录一次。额度刷新会在需要时后台启动 Cola，自动进入余额页，读取后返回。', '若开关已开但检查仍未授权，请从辅助功能列表移除旧 Quota Desk，用「＋」选取「应用程序」里的当前版本，重新打开后刷新。也可摘录总积分。']
};
export function sourceGuide(id) {
  return SOURCE_GUIDES[id] || ['手动记录的官方用量。', '在产品自己的账户或账单页找到额度、周期和重置时间，然后点「手动记录」。', '可填已用或剩余百分比，或填剩余数量和总量。只有余额且不知道总量时，填「额外积分 / 余额」。'];
}

// Kept beside each provider's setup guide so quota and usage prerequisites can be compared.
export const READING_METHODS = [
  ['ChatGPT / Codex', '本机 Codex 登录，后台查询账户额度', '本机 Codex 与 Work 会话日志；普通聊天见统计详情'],
  ['Grokbuild、Grokbot', 'Tabbit 中的 Grokbuild 账户', '同一份网页账单，按模型分别归属'],
  ['ZCode', 'Tabbit 中的智谱账户', '本机请求台账；积分取网页账单'],
  ['MiniMax', '本机登录有效即可；过期时打开 MiniMax Code 续期', '本机请求台账'],
  ['Cola', '按需后台启动已登录的 Cola，读完返回', '本机账号的会话日志，可退出 Cola'],
  ['Cue', '按需后台启动已登录的 Cue，进入每周用量', '本机会话积分；尚无逐请求 Token'],
  ['Hark', 'Tabbit 网页登录，额度可回退到已打开的 App', '日、月额度与 Chat、Projects 可见问答文本估算'],
  ['Devin', 'Tabbit 中的 Devin 账户', '本机 Desktop / CLI 请求自动读取；点「刷新统计」更新网页会话和费用'],
  ['Gemini Jio', '已登录 Jio 的 Chrome 窗口，自动临时读取用量页', '网页周期额度；尚无逐请求 Token'],
  ['Gemini Pro', 'Tabbit 中付费账号的 Gemini 登录', '网页周期额度；尚无逐请求 Token'],
  ['Antigravity', '后台读取 Antigravity 的 Settings → Usage（旧版 Models），两组额度分别计量', '本机生成记录，可退出 App'],
  ['Muse', 'Tabbit 中的 Muse 登录', '网页周期额度；尚无逐请求 Token'],
  ['YouMind', 'Tabbit 中的 YouMind 登录', '网页积分账单'],
  ['Kimi', '本机会员登录，或 Tabbit 中的 Kimi 登录', '本机 Kimi Code 请求；网页聊天未覆盖']
];

export const THEMES = [
  {id:'system',name:'系统单色',description:'随 Mac 明暗切换 · 系统字体'},
  {id:'sage',name:'鼠尾草',description:'浅灰绿 · 圆体数字'},
  {id:'paper',name:'暖纸',description:'暖白底 · 衬线标题与数字'},
  {id:'navy',name:'午夜蓝',description:'深蓝底 · 等宽数字'},
  { id: 'gemini', name: 'Gemini', description: '哑光曜石黑 · 胶囊控件与星辉蓝' },
  { id: 'claude', name: 'Claude', description: '暖羊皮纸 · 衬线标题与陶土橙' },
  { id: 'apple', name: 'Apple', description: 'macOS 原生 · 自适应明暗与毛玻璃' }
];

export const APP_ICONS = [
  {id:'terracotta',name:'陶土橙',bg:'#D97757',fg:'#FAF9F5',dim:'rgba(250,249,245,.34)',tail:'#FAF9F5',border:null},
  {id:'parchment',name:'羊皮纸',bg:'#FAF9F5',fg:'#D97757',dim:'rgba(217,119,87,.28)',tail:'#D97757',border:'#D97757'},
  {id:'obsidian',name:'曜石黑',bg:'#1E1E1D',fg:'#D97757',dim:'rgba(217,119,87,.26)',tail:'#D97757',border:null},
  {id:'sage',name:'鼠尾草',bg:'#2C4A3E',fg:'#F2EFE9',dim:'rgba(181,212,188,.32)',tail:'#F2EFE9',border:null},
  {id:'slate',name:'岩板蓝',bg:'#2E3A47',fg:'#F4F1EA',dim:'rgba(244,241,234,.30)',tail:'#D97757',border:null}
];

// Presentation only. Keep the original billing identity for usage and pricing.
export function poolTitles(row){
  if(row.providerId==='antigravity' && row.displayKey==='gemini')return ['Antigravity','Gemini'];
  if(row.providerId==='geminipro' && row.displayKey==='web')return ['Gemini','Google AI Pro'];
  if(row.providerId==='grokbot')return ['Grokbot','Grokbuild'];
  if(row.providerId==='cursor')return [row.displayKey==='grok'?'Grok':'Other Models','Grokbuild'];
  if(row.providerId==='antigravity'||row.providerId==='chatgpt')return [row.poolName,row.productName];
  return [row.productName,row.poolName];
}
