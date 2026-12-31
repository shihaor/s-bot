import { useMemo, useState } from 'react';
import { Button, Empty, Input, Tooltip, Typography } from 'antd';
import { SearchOutlined } from '@ant-design/icons';

export const EMOJI_RECENT_KEY = 'sbot.emoji.recent.v1';

interface EmojiCategory {
  id: string;
  label: string;
  icon: string;
  items: string[];
}

const CATEGORIES: EmojiCategory[] = [
  {
    id: 'smile',
    label: '表情',
    icon: '😀',
    items: [
      '😀', '😃', '😄', '😁', '😆', '😅', '😂', '🤣', '😊', '😇', '🙂', '🙃', '😉', '😌', '😍', '🥰',
      '😘', '😗', '😙', '😚', '😋', '😛', '😝', '😜', '🤪', '🤨', '🧐', '🤓', '😎', '🥳', '😏', '😒',
      '😞', '😔', '😟', '😕', '🙁', '☹️', '😣', '😖', '😫', '😩', '🥺', '😢', '😭', '😤', '😠', '😡',
      '🤬', '🤯', '😳', '🥵', '🥶', '😱', '😨', '😰', '😥', '😓', '🤗', '🤔', '🤭', '🤫', '🤥', '😶',
      '😐', '😑', '😬', '🙄', '😯', '😦', '😧', '😮', '😲', '🥱', '😴', '🤤', '😪', '😵', '🤐', '🥴',
      '🤢', '🤮', '🤧', '🤒', '🤕', '🤠', '😈', '👿', '👹', '👺', '🤡', '💩', '👻', '💀', '☠️', '👽',
      '👾', '🤖', '🎃', '😺', '😸', '😹', '😻', '😼', '😽', '🙀', '😿', '😾',
    ],
  },
  {
    id: 'gesture',
    label: '手势',
    icon: '👍',
    items: [
      '👍', '👎', '👌', '✌️', '🤞', '🤟', '🤘', '🤙', '👈', '👉', '👆', '👇', '☝️', '✋', '🤚', '🖐️',
      '🖖', '👋', '🤝', '🙏', '✍️', '💅', '🤳', '💪', '🦾', '👏', '🙌', '👐', '🤲', '🤜', '🤛', '✊', '👊',
    ],
  },
  {
    id: 'heart',
    label: '爱心',
    icon: '❤️',
    items: [
      '❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '🤎', '💔', '💕', '💞', '💓', '💗', '💖', '💘',
      '💝', '💟', '💋', '💌', '😻', '💐', '🌹', '✨', '💫', '⭐', '🌟',
    ],
  },
  {
    id: 'symbol',
    label: '符号',
    icon: '✅',
    items: [
      '✅', '❌', '⚠️', '❗', '❓', '💯', '🔥', '⚡', '🎉', '🎊', '🎁', '🏆', '🥇', '🎯', '📌', '📎',
      '🔗', '📝', '📄', '📁', '🔒', '🔓', '🔑', '💡', '🔧', '🔨', '⚙️', '🚀', '⏰', '⏳', '📅', '📊',
      '📈', '📉', '💬', '💭', '👀', '🙈', '🙉', '🙊', '🤝', '👏', '🫡', '🤔', '🤷', '🤦',
    ],
  },
  {
    id: 'kaomoji',
    label: '颜文字',
    icon: '(≧▽≦)',
    items: [
      '(≧▽≦)', '(￣▽￣)', '(´▽｀)', '(・ω・)', '( ͡° ͜ʖ ͡°)', '¯\\_(ツ)_/¯', 'ヽ(•‿•)ノ', 'ヽ(￣▽￣)ﾉ',
      '(๑•̀ㅂ•́)و✧', '(ﾉ◕ヮ◕)ﾉ*:･ﾟ✧', '(づ｡◕‿‿◕｡)づ', '(づ￣ ³￣)づ', '( •̀ ω •́ )✧', '(｡•̀ᴗ-)✧',
      '(╯°□°）╯︵ ┻━┻', '┬─┬ノ( º _ ºノ)', '(｡•́︿•̀｡)', '(╥﹏╥)', '(T_T)', '(；′⌒`)', '(´;ω;`)',
      '(╯︵╰,)', '(¬‿¬)', '(¬_¬)', '(o´▽`o)', '(✿◠‿◠)', '٩(◕‿◕)۶', '(ง •̀_•́)ง', '(⊙_⊙)', '(O_O)',
      '(✧∇✧)', '(≧∇≦)/', '(￣ω￣)', '(＾▽＾)', '( ˘ω˘ )', '(•_•)', '(´。＿。`)', '(；一_一)', '(｀・ω・´)',
    ],
  },
];

const HINTS: Record<string, string> = {
  '😀': '笑 开心 smile happy', '😄': '笑 开心 smile', '😁': '笑 开心 grin', '😆': '笑 开心 laugh',
  '😂': '笑哭 大笑 笑死 laugh cry joy', '🤣': '笑哭 爆笑 rofl', '😊': '微笑 开心 smile blush',
  '😍': '喜欢 爱 heart eyes love', '🥰': '爱 喜欢 love', '😘': '亲亲 kiss', '😋': '好吃 馋 yum',
  '🤔': '思考 想想 think', '🤨': '怀疑 挑眉', '😎': '酷 cool', '🥳': '庆祝 开心 party',
  '😏': '坏笑 smirk', '😒': '无语 unamused', '😔': '失落 sad', '😟': '担心 worried', '😢': '哭 难过 cry sad',
  '😭': '大哭 哭 sob cry', '😤': '生气 哼 huff', '😡': '生气 愤怒 angry', '🤯': '爆炸 震惊 mind blown',
  '😱': '震惊 吓 scream', '😨': '害怕 fear', '😰': '紧张 anxious', '😅': '尴尬 汗 sweat',
  '🙄': '翻白眼 eye roll', '🤗': '拥抱 hug', '🤭': '偷笑 giggle', '🤫': '嘘 shush', '😴': '睡觉 困 sleep',
  '👍': '赞 好的 同意 顶 thumbs up good ok', '👎': '踩 不行 thumbs down bad', '👌': 'ok 没问题',
  '✌️': '胜利 耶 peace victory', '🙏': '谢谢 拜托 祈求 thanks please', '👏': '鼓掌 厉害 clap',
  '🙌': '举手 万岁 hooray', '💪': '加油 强壮 muscle', '👊': '拳头 fist', '👋': '挥手 你好 再见 hi bye',
  '❤️': '爱心 喜欢 红心 heart love', '💔': '心碎 broken heart', '💯': '满分 100', '🔥': '火 热门 fire hot',
  '⭐': '星 收藏 star', '✨': '闪光 闪耀 sparkle', '⚡': '闪电 快 zap', '🎉': '庆祝 开心 party tada',
  '🎊': '庆祝 confetti', '🎁': '礼物 gift', '🏆': '奖杯 冠军 trophy', '🎯': '目标 命中 target',
  '✅': '对 通过 完成 check ok yes', '❌': '错 不 失败 cross no x', '⚠️': '警告 注意 warning',
  '❗': '感叹 注意 exclamation', '❓': '问号 疑问 question', '💡': '想法 主意 idea bulb',
  '🚀': '火箭 发布 上线 rocket launch', '⏰': '闹钟 时间 alarm', '📝': '记录 笔记 memo',
  '👀': '看 围观 eyes', '🤝': '握手 合作 handshake', '🤦': '无语 扶额 facepalm', '🤷': '摊手 shrug',
};

function loadRecent(): string[] {
  try {
    const arr = JSON.parse(localStorage.getItem(EMOJI_RECENT_KEY) ?? '[]');
    return Array.isArray(arr) ? arr.map(String).slice(0, 24) : [];
  } catch {
    return [];
  }
}

export function EmojiPicker({ onPick }: { onPick: (emoji: string) => void }) {
  const [cat, setCat] = useState('smile');
  const [query, setQuery] = useState('');
  const [recent, setRecent] = useState<string[]>(loadRecent);

  const pick = (emoji: string) => {
    onPick(emoji);
    const next = [emoji, ...recent.filter((x) => x !== emoji)].slice(0, 24);
    setRecent(next);
    try { localStorage.setItem(EMOJI_RECENT_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  };

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q) {
      const pool: string[] = [];
      const seen = new Set<string>();
      for (const c of CATEGORIES) {
        for (const e of c.items) {
          if (seen.has(e)) continue;
          seen.add(e);
          const hint = HINTS[e] ?? '';
          if (e.toLowerCase().includes(q) || hint.includes(q)) pool.push(e);
        }
      }
      for (const e of recent) {
        if (seen.has(e)) continue;
        const hint = HINTS[e] ?? '';
        if (e.toLowerCase().includes(q) || hint.includes(q)) { seen.add(e); pool.unshift(e); }
      }
      return pool;
    }
    if (cat === 'recent') return recent;
    return CATEGORIES.find((c) => c.id === cat)?.items ?? [];
  }, [cat, query, recent]);

  return (
    <div className="emoji-panel" onMouseDown={(e) => e.stopPropagation()}>
      <div className="emoji-search">
        <Input
          size="small"
          prefix={<SearchOutlined />}
          allowClear
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索表情：笑、赞、庆祝、ok…"
        />
      </div>
      <div className="emoji-tabs">
        <Tooltip title="最近使用">
          <Button
            type="text"
            size="small"
            className={cat === 'recent' && !query ? 'on' : ''}
            onClick={() => { setQuery(''); setCat('recent'); }}
          >
            🕘
          </Button>
        </Tooltip>
        {CATEGORIES.map((c) => (
          <Tooltip key={c.id} title={c.label}>
            <Button
              type="text"
              size="small"
              className={cat === c.id && !query ? 'on' : ''}
              onClick={() => { setQuery(''); setCat(c.id); }}
            >
              {c.icon}
            </Button>
          </Tooltip>
        ))}
      </div>
      <div className={`emoji-grid${cat === 'kaomoji' ? ' kaomoji' : ''}`}>
        {shown.length === 0 && (
          <div className="emoji-empty">
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={cat === 'recent' && !query ? '还没有最近使用的表情' : '没有找到匹配的表情'}
            />
          </div>
        )}
        {shown.map((e, i) => (
          <Button
            key={`${e}_${i}`}
            type="text"
            className={cat === 'kaomoji' ? 'kao' : ''}
            title={HINTS[e] ?? e}
            onClick={() => pick(e)}
          >
            {e}
          </Button>
        ))}
      </div>
      <div className="emoji-foot">
        <Typography.Text type="secondary">{cat === 'kaomoji' ? '颜文字' : '点击表情插入到输入框'}</Typography.Text>
        <Typography.Text type="secondary">{shown.length} 个</Typography.Text>
      </div>
    </div>
  );
}
