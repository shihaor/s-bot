export type IdlePhase = 'awake' | 'freezing' | 'playing' | 'thawing';

/** 输入框空闲彩蛋：结冰后小人跑出来打冰球 */
function SkaterShape({ jersey, helmet, accent }: { jersey: string; helmet: string; accent: string }) {
  return (
    <g className="skater-body">
      <ellipse className="skater-shadow" cx="0" cy="2.5" rx="15" ry="3.3" />
      {/* 腿和冰鞋 */}
      <path d="M-4 -14 L-9 -3" stroke="#1e293b" strokeWidth="4.6" strokeLinecap="round" />
      <path d="M-12 -1 L-4 -1" stroke="#dbeafe" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M-4 -14 L6 -4" stroke="#27364d" strokeWidth="4.6" strokeLinecap="round" />
      <path d="M4 -1 L12 -1" stroke="#f1f5f9" strokeWidth="2.4" strokeLinecap="round" />
      {/* 球衣 */}
      <path d="M-9 -30 Q0 -36 9 -30 L10 -13 Q0 -8 -10 -13 Z" fill={jersey} stroke="#0f172a" strokeWidth="1.2" />
      <path d="M-9 -19 Q0 -15 9 -19" stroke={accent} strokeWidth="3" fill="none" opacity="0.85" />
      {/* 后手 */}
      <path d="M-8 -27 Q-14 -21 -13 -15" stroke={jersey} strokeWidth="4" strokeLinecap="round" fill="none" />
      {/* 头和安全帽 */}
      <circle cx="0" cy="-40" r="8" fill="#ffd9bd" stroke="#0f172a" strokeWidth="1.2" />
      <path d="M-8.2 -42 A8.2 8.2 0 0 1 8.2 -42 Z" fill={helmet} stroke="#0f172a" strokeWidth="1.1" />
      <path d="M-8 -41.5 Q0 -42.5 8 -41.5" stroke="#f8fafc" strokeWidth="1.6" fill="none" opacity="0.8" />
      <circle cx="2.6" cy="-39" r="1.1" fill="#0f172a" />
      <path d="M1.6 -35.8 Q3.6 -34.5 5.4 -36" stroke="#b45309" strokeWidth="1" fill="none" strokeLinecap="round" />
      {/* 前手和球杆 */}
      <g className="stick-arm">
        <path d="M7 -27 Q14 -22 17 -16" stroke={jersey} strokeWidth="4" strokeLinecap="round" fill="none" />
        <path d="M14 -18 L30 -10" stroke="#c58a4a" strokeWidth="2.2" strokeLinecap="round" />
        <path d="M29 -10 L37 -10" stroke="#1e293b" strokeWidth="2.8" strokeLinecap="round" />
      </g>
    </g>
  );
}

export function IdleHockey({ phase }: { phase: IdlePhase }) {
  if (phase === 'awake') return null;
  const playing = phase === 'playing';
  return (
    <div className={`idle-hockey ${phase}`} aria-hidden="true">
      <svg className="hockey-svg" viewBox="0 0 640 96" preserveAspectRatio="xMidYMax meet">
        <defs>
          <linearGradient id="hockeyIce" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#d9f2ff" stopOpacity="0.05" />
            <stop offset="55%" stopColor="#9ed8ff" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#dff6ff" stopOpacity="0.56" />
          </linearGradient>
          <radialGradient id="hockeyGlow" cx="50%" cy="92%" r="58%">
            <stop offset="0%" stopColor="#7dc8ff" stopOpacity="0.25" />
            <stop offset="100%" stopColor="#7dc8ff" stopOpacity="0" />
          </radialGradient>
        </defs>

        {/* 冰面与隐约的球场线 */}
        <ellipse cx="320" cy="86" rx="305" ry="22" fill="url(#hockeyGlow)" />
        <ellipse cx="320" cy="85" rx="292" ry="12.5" fill="url(#hockeyIce)" />
        <path className="rink-board" d="M34 84 H606" stroke="#bfe7ff" strokeOpacity="0.39" strokeWidth="1.4" strokeLinecap="round" />
        <ellipse cx="320" cy="85" rx="44" ry="7.5" fill="none" stroke="#d6f1ff" strokeOpacity="0.3" strokeWidth="1.2" />
        <path d="M320 77.5 V92.5" stroke="#d6f1ff" strokeOpacity="0.24" strokeWidth="1.2" />
        <path d="M90 78 V91 M122 78 V91 M518 78 V91 M550 78 V91" stroke="#d6f1ff" strokeOpacity="0.17" strokeWidth="1.2" />

        {/* 右侧球门 */}
        <g className="rink-goal" transform="translate(594 84)">
          <path d="M0 0 V-21 L-20 -17 V0" fill="rgba(9,20,38,0.42)" stroke="#b9dff5" strokeOpacity="0.68" strokeWidth="1.5" strokeLinejoin="round" />
          <path d="M-20 -11 H0 M-20 -6 H0 M-13 -19 V0 M-7 -20 V0" stroke="#b9dff5" strokeOpacity="0.34" strokeWidth="1" />
          <path d="M0 0 V-21" stroke="#e7f6ff" strokeOpacity="0.75" strokeWidth="2" strokeLinecap="round" />
        </g>

        {/* 飘雪 */}
        <g className="hockey-snow">
          <circle cx="92" cy="22" r="1.4" />
          <circle cx="212" cy="14" r="1.1" />
          <circle cx="388" cy="20" r="1.4" />
          <circle cx="478" cy="12" r="1" />
          <circle cx="568" cy="24" r="1.3" />
          <circle cx="300" cy="8" r="1" />
        </g>

        {/* 冰球 */}
        <g className="hockey-puck">
          <ellipse cx="1.5" cy="2" rx="7.5" ry="3.5" fill="rgba(4,12,24,0.35)" />
          <ellipse cx="0" cy="0" rx="7.5" ry="3.6" fill="#0b1324" />
          <ellipse cx="0" cy="-1.2" rx="6.8" ry="2.6" fill="#334155" />
          <ellipse cx="-1.5" cy="-1.9" rx="2.8" ry="1" fill="#64748b" opacity="0.7" />
        </g>

        {playing && (
          <>
            <g className="skater skater-a">
              <SkaterShape jersey="#5b9cff" helmet="#1d4ed8" accent="#dbeafe" />
            </g>
            <g className="skater skater-b">
              <SkaterShape jersey="#ff836f" helmet="#b91c1c" accent="#ffe4d6" />
            </g>
            <g className="skater skater-goalie">
              <SkaterShape jersey="#4ad6a4" helmet="#047857" accent="#d1fae5" />
            </g>
          </>
        )}
      </svg>
      {playing && <div className="hockey-goal-pop">GOAL!</div>}
    </div>
  );
}
