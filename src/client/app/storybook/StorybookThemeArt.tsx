import { useEffect, useState } from 'react'
import { storybookThemeCoverUrl } from '../hostClient/storybook'

const PHOTO_THEMES = new Set([
  'magical-forest',
  'star-adventure',
  'dinosaur-world',
  'princess-castle',
  'ocean-adventure',
  'kindergarten-diary',
])

/**
 * 4:3 storybook theme preview artwork.
 * Loads local bundled theme PNGs via Host route (falls back to inline vector art if offline or for custom theme).
 */
export function StorybookThemeArt({ themeId }: { themeId: string }) {
  const [fallback, setFallback] = useState(false)
  useEffect(() => { setFallback(false) }, [themeId])

  if (PHOTO_THEMES.has(themeId) && !fallback) {
    return (
      <img
        src={storybookThemeCoverUrl(themeId)}
        alt=""
        className="pa-sb-theme-img"
        loading="lazy"
        onError={() => setFallback(true)}
      />
    )
  }

  return <StorybookThemeFallbackSvg themeId={themeId} />
}

function StorybookThemeFallbackSvg({ themeId }: { themeId: string }) {
  switch (themeId) {
    case 'magical-forest':
      return (
        <svg viewBox="0 0 240 180" className="pa-sb-theme-svg" aria-hidden="true">
          <defs>
            <linearGradient id="sb-mf-sky" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#f6d59b" />
              <stop offset="55%" stopColor="#d9c68a" />
              <stop offset="100%" stopColor="#6c8c54" />
            </linearGradient>
            <radialGradient id="sb-mf-glow" cx="50%" cy="42%" r="48%">
              <stop offset="0%" stopColor="#fff8d6" stopOpacity="0.95" />
              <stop offset="100%" stopColor="#f6d59b" stopOpacity="0" />
            </radialGradient>
          </defs>
          <rect width="240" height="180" fill="url(#sb-mf-sky)" />
          <rect width="240" height="180" fill="url(#sb-mf-glow)" />
          {/* Background trees */}
          <path d="M-10 130 Q35 65 80 120 Q120 75 165 118 Q205 60 250 125 L250 180 L-10 180 Z" fill="#4f7443" opacity="0.65" />
          <path d="M0 148 Q60 112 125 138 Q180 118 240 146 L240 180 L0 180 Z" fill="#5e8348" />
          {/* Winding warm golden path */}
          <path d="M96 180 Q114 146 122 128 Q128 115 134 108 L142 108 Q138 124 146 146 Q156 168 164 180 Z" fill="#ebd29d" />
          {/* Giant storybook flowers */}
          <g transform="translate(26 42)">
            <path d="M10 92 Q8 55 12 22" stroke="#456b3a" strokeWidth="4" fill="none" />
            <ellipse cx="12" cy="18" rx="18" ry="8" fill="#e99a8e" transform="rotate(-18 12 18)" />
            <ellipse cx="12" cy="18" rx="18" ry="8" fill="#f3b4a5" transform="rotate(24 12 18)" />
            <circle cx="12" cy="18" r="6" fill="#d98245" />
          </g>
          <g transform="translate(198 34)">
            <path d="M8 100 Q12 60 8 24" stroke="#456b3a" strokeWidth="4" fill="none" />
            <ellipse cx="8" cy="20" rx="16" ry="7" fill="#f7cf63" transform="rotate(-20 8 20)" />
            <ellipse cx="8" cy="20" rx="16" ry="7" fill="#fae189" transform="rotate(28 8 20)" />
            <circle cx="8" cy="20" r="6" fill="#c77732" />
          </g>
          {/* Cute mushrooms */}
          <g transform="translate(36 144)">
            <rect x="6" y="10" width="8" height="14" rx="3" fill="#f6ead4" />
            <path d="M0 12 Q10 -2 20 12 Z" fill="#c96548" />
            <circle cx="7" cy="7" r="2" fill="#fff7e6" />
            <circle cx="14" cy="9" r="1.5" fill="#fff7e6" />
          </g>
          {/* Cute little white bunny with backpack */}
          <g transform="translate(124 94)">
            <ellipse cx="16" cy="48" rx="16" ry="6" fill="#3a522c" opacity="0.28" />
            <ellipse cx="26" cy="30" rx="7" ry="10" fill="#c99358" />
            <ellipse cx="15" cy="34" rx="12" ry="14" fill="#fff8ec" />
            <ellipse cx="10" cy="4" rx="4" ry="12" fill="#fff8ec" transform="rotate(-12 10 4)" />
            <ellipse cx="10" cy="5" rx="2" ry="8" fill="#f2c4ba" transform="rotate(-12 10 5)" />
            <ellipse cx="20" cy="4" rx="4" ry="12" fill="#fff8ec" transform="rotate(14 20 4)" />
            <ellipse cx="20" cy="5" rx="2" ry="8" fill="#f2c4ba" transform="rotate(14 20 5)" />
            <circle cx="15" cy="18" r="11" fill="#fff8ec" />
            <circle cx="11" cy="17" r="1.7" fill="#463225" />
            <circle cx="19" cy="17" r="1.7" fill="#463225" />
            <circle cx="15" cy="20" r="1.3" fill="#e58c84" />
            <circle cx="8" cy="20" r="2.2" fill="#f3b9b2" opacity="0.7" />
            <circle cx="22" cy="20" r="2.2" fill="#f3b9b2" opacity="0.7" />
          </g>
          {/* Glowing magical fireflies */}
          {[[66, 62, 3], [92, 48, 2.5], [164, 58, 3.2], [182, 92, 2.5], [84, 118, 2.8], [168, 128, 2.2]].map(([x, y, r], i) => (
            <g key={i}>
              <circle cx={x} cy={y} r={r * 2.4} fill="#fff3b0" opacity="0.35" />
              <circle cx={x} cy={y} r={r} fill="#fffbe6" />
            </g>
          ))}
        </svg>
      )

    case 'star-adventure':
      return (
        <svg viewBox="0 0 240 180" className="pa-sb-theme-svg" aria-hidden="true">
          <defs>
            <linearGradient id="sb-sa-bg" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#322d69" />
              <stop offset="50%" stopColor="#6556a4" />
              <stop offset="100%" stopColor="#c58bb8" />
            </linearGradient>
          </defs>
          <rect width="240" height="180" fill="url(#sb-sa-bg)" />
          {/* Soft pastel nebula clouds */}
          <ellipse cx="36" cy="22" rx="68" ry="34" fill="#f2a7cb" opacity="0.38" />
          <ellipse cx="212" cy="156" rx="76" ry="38" fill="#f4b3cf" opacity="0.45" />
          <ellipse cx="120" cy="90" rx="66" ry="52" fill="#9bc2f7" opacity="0.22" />
          {/* Shooting star */}
          <path d="M168 24 L216 56" stroke="#fff6cf" strokeWidth="2.5" strokeLinecap="round" opacity="0.85" />
          <circle cx="168" cy="24" r="3" fill="#fffbe6" />
          {/* Friendly mint planet */}
          <g transform="translate(46 78)">
            <circle cx="0" cy="0" r="18" fill="#77cb83" />
            <circle cx="-5" cy="-2" r="2" fill="#23472a" />
            <circle cx="5" cy="-2" r="2" fill="#23472a" />
            <path d="M-4 4 Q0 8 4 4" stroke="#23472a" strokeWidth="1.8" fill="none" strokeLinecap="round" />
          </g>
          {/* Ringed coral planet */}
          <g transform="translate(64 132)">
            <circle cx="0" cy="0" r="16" fill="#eb7c6e" />
            <ellipse cx="0" cy="2" rx="28" ry="7" fill="none" stroke="#f8cc82" strokeWidth="4" transform="rotate(-14)" />
            <circle cx="-4" cy="-2" r="1.8" fill="#4f221d" />
            <circle cx="4" cy="-2" r="1.8" fill="#4f221d" />
            <path d="M-3 3 Q0 6 3 3" stroke="#4f221d" strokeWidth="1.5" fill="none" strokeLinecap="round" />
          </g>
          {/* Striped blue planet */}
          <g transform="translate(194 74)">
            <circle cx="0" cy="0" r="13" fill="#5da6e0" />
            <path d="M-12 -3 Q0 -6 12 -3" stroke="#f7d47c" strokeWidth="3" fill="none" />
            <path d="M-12 4 Q0 2 12 4" stroke="#f7d47c" strokeWidth="2.5" fill="none" />
          </g>
          {/* Cute little astronaut */}
          <g transform="translate(122 86)">
            <rect x="-14" y="14" width="28" height="32" rx="12" fill="#f7f4f0" stroke="#c8c5d4" strokeWidth="2" />
            <rect x="-7" y="21" width="14" height="10" rx="3" fill="#90a2c7" />
            <circle cx="-3" cy="26" r="2" fill="#f49d6e" />
            <circle cx="3" cy="26" r="2" fill="#84d2a6" />
            {/* Helmet */}
            <circle cx="0" cy="-6" r="24" fill="#ffffff" stroke="#d0cee0" strokeWidth="2.5" />
            <circle cx="0" cy="-5" r="17" fill="#fce4cf" />
            <path d="M-14 -12 Q0 -22 14 -12 Q10 -20 0 -20 Q-10 -20 -14 -12 Z" fill="#6b4532" />
            <circle cx="-6" cy="-5" r="2.2" fill="#3a271d" />
            <circle cx="6" cy="-5" r="2.2" fill="#3a271d" />
            <path d="M-4 1 Q0 5 4 1" stroke="#c8685a" strokeWidth="2" fill="none" strokeLinecap="round" />
            {/* Waving arms */}
            <path d="M-14 20 L-26 10" stroke="#f7f4f0" strokeWidth="8" strokeLinecap="round" />
            <path d="M14 20 L26 28" stroke="#f7f4f0" strokeWidth="8" strokeLinecap="round" />
          </g>
          {/* Sparkles */}
          {[[26, 36], [104, 24], [160, 128], [212, 34], [28, 152], [148, 42]].map(([x, y], i) => (
            <circle key={i} cx={x} cy={y} r={i % 2 === 0 ? 2.4 : 1.6} fill="#fff9d9" />
          ))}
        </svg>
      )

    case 'dinosaur-world':
      return (
        <svg viewBox="0 0 240 180" className="pa-sb-theme-svg" aria-hidden="true">
          <defs>
            <linearGradient id="sb-dw-bg" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#a7c977" />
              <stop offset="50%" stopColor="#5c8a47" />
              <stop offset="100%" stopColor="#2e4d28" />
            </linearGradient>
          </defs>
          <rect width="240" height="180" fill="url(#sb-dw-bg)" />
          {/* Warm sunbeams */}
          <polygon points="75,0 132,0 164,180 42,180" fill="#fef0b5" opacity="0.22" />
          {/* Lush ferns */}
          <path d="M0 180 Q38 110 88 158 L0 180 Z" fill="#3c6633" />
          <path d="M240 180 Q196 104 152 156 L240 180 Z" fill="#365c2e" />
          <ellipse cx="122" cy="156" rx="54" ry="12" fill="#233b1d" opacity="0.45" />
          {/* Friendly baby teal dinosaur with orange spines */}
          <g transform="translate(120 108)">
            {/* Tail */}
            <path d="M20 18 Q48 16 62 0 Q50 28 18 32 Z" fill="#1ea394" />
            {/* Orange spines */}
            <polygon points="-24,-46 -18,-56 -12,-45" fill="#f07e3a" />
            <polygon points="-10,-48 -3,-58 4,-46" fill="#f07e3a" />
            <polygon points="4,-40 13,-47 16,-35" fill="#f07e3a" />
            <polygon points="14,-24 25,-28 24,-15" fill="#f07e3a" />
            <polygon points="22,-6 33,-8 29,4" fill="#f07e3a" />
            {/* Body & cream belly */}
            <ellipse cx="4" cy="10" rx="26" ry="28" fill="#1ea394" />
            <ellipse cx="-8" cy="14" rx="14" ry="20" fill="#f5de8a" />
            {/* Legs */}
            <rect x="-18" y="28" width="14" height="20" rx="6" fill="#17887b" />
            <rect x="6" y="28" width="14" height="20" rx="6" fill="#17887b" />
            {/* Head */}
            <ellipse cx="-12" cy="-26" rx="26" ry="20" fill="#22b2a2" />
            <circle cx="-18" cy="-28" r="6" fill="#133d3a" />
            <circle cx="-20" cy="-30" r="2.2" fill="#ffffff" />
            <path d="M-32 -16 Q-18 -10 -6 -16" stroke="#0f4f4a" strokeWidth="2.2" fill="none" strokeLinecap="round" />
            <circle cx="-30" cy="-22" r="2" fill="#126960" />
            {/* Cute golden spots */}
            <circle cx="8" cy="4" r="3" fill="#f7c85c" />
            <circle cx="16" cy="14" r="2.5" fill="#f7c85c" />
            <circle cx="2" cy="-34" r="2.5" fill="#f7c85c" />
          </g>
          {/* Butterflies */}
          <g transform="translate(56 54)">
            <ellipse cx="-5" cy="0" rx="6" ry="4" fill="#f59a3d" transform="rotate(-20 -5 0)" />
            <ellipse cx="5" cy="0" rx="6" ry="4" fill="#f59a3d" transform="rotate(20 5 0)" />
          </g>
          <g transform="translate(184 62)">
            <ellipse cx="-5" cy="0" rx="6" ry="4" fill="#e580b2" transform="rotate(-20 -5 0)" />
            <ellipse cx="5" cy="0" rx="6" ry="4" fill="#e580b2" transform="rotate(20 5 0)" />
          </g>
        </svg>
      )

    case 'princess-castle':
      return (
        <svg viewBox="0 0 240 180" className="pa-sb-theme-svg" aria-hidden="true">
          <defs>
            <linearGradient id="sb-pc-sky" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#d9b2c9" />
              <stop offset="55%" stopColor="#f3d4de" />
              <stop offset="100%" stopColor="#faeae6" />
            </linearGradient>
          </defs>
          <rect width="240" height="180" fill="url(#sb-pc-sky)" />
          {/* Crescent moon */}
          <path d="M36 22 A14 14 0 1 0 50 38 A11 11 0 1 1 36 22 Z" fill="#fff8e0" />
          {/* Soft pastel clouds */}
          <ellipse cx="120" cy="146" rx="130" ry="38" fill="#fff7f5" />
          {/* Fairytale castle */}
          <g transform="translate(70 42)">
            <rect x="20" y="48" width="60" height="58" fill="#f9edf2" stroke="#d4adc1" strokeWidth="1.5" />
            <rect x="6" y="60" width="20" height="46" fill="#f4e0ea" stroke="#d4adc1" strokeWidth="1.5" />
            <rect x="74" y="60" width="20" height="46" fill="#f4e0ea" stroke="#d4adc1" strokeWidth="1.5" />
            <rect x="40" y="24" width="20" height="82" fill="#fff5f8" stroke="#d4adc1" strokeWidth="1.5" />
            {/* Spires */}
            <polygon points="4,60 16,32 28,60" fill="#c78fb5" />
            <polygon points="72,60 84,32 96,60" fill="#c78fb5" />
            <polygon points="36,24 50,-4 64,24" fill="#b77ca7" />
            {/* Castle gate */}
            <path d="M42 106 L42 84 A8 8 0 0 1 58 84 L58 106 Z" fill="#9c6f8e" />
            {/* Windows */}
            <circle cx="50" cy="40" r="3.5" fill="#f7d388" />
            <circle cx="16" cy="74" r="2.8" fill="#f7d388" />
            <circle cx="84" cy="74" r="2.8" fill="#f7d388" />
          </g>
          {/* Blooming pastel rose garden foreground */}
          {[[26, 154, '#f0a6be'], [54, 164, '#f7c5d3'], [188, 152, '#f0a6be'], [212, 164, '#e99eb9'], [156, 166, '#f6d1dc']].map(([x, y, c], i) => (
            <circle key={i} cx={x as number} cy={y as number} r="14" fill={c as string} opacity="0.85" />
          ))}
          {[[62, 26], [116, 18], [176, 30], [204, 48], [148, 36]].map(([x, y], i) => (
            <circle key={i} cx={x} cy={y} r="2" fill="#fffbe8" />
          ))}
        </svg>
      )

    case 'ocean-adventure':
      return (
        <svg viewBox="0 0 240 180" className="pa-sb-theme-svg" aria-hidden="true">
          <defs>
            <linearGradient id="sb-oa-sea" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#66c7d9" />
              <stop offset="45%" stopColor="#267ea6" />
              <stop offset="100%" stopColor="#13456b" />
            </linearGradient>
          </defs>
          <rect width="240" height="180" fill="url(#sb-oa-sea)" />
          {/* Underwater light rays */}
          <polygon points="88,0 152,0 198,180 42,180" fill="#d9fbff" opacity="0.18" />
          <polygon points="108,0 132,0 148,180 92,180" fill="#fff6d4" opacity="0.16" />
          {/* Coral reef */}
          <path d="M0 180 L0 134 Q18 118 28 144 Q42 126 56 156 L66 180 Z" fill="#e5788f" />
          <path d="M240 180 L240 132 Q218 116 206 146 Q192 128 180 158 L170 180 Z" fill="#ef9c5a" />
          {/* Heroic sea turtle wearing red cape */}
          <g transform="translate(120 100)">
            {/* Flowing red cape */}
            <path d="M-8 -16 Q30 -32 62 -18 Q48 2 14 4 Z" fill="#cf3d3a" />
            {/* Flippers */}
            <ellipse cx="-26" cy="22" rx="18" ry="8" fill="#5da68c" transform="rotate(-28 -26 22)" />
            <ellipse cx="32" cy="18" rx="16" ry="7" fill="#5da68c" transform="rotate(24 32 18)" />
            {/* Shell */}
            <ellipse cx="10" cy="6" rx="34" ry="22" fill="#3a7b78" stroke="#e2b462" strokeWidth="2.5" />
            <ellipse cx="10" cy="6" rx="20" ry="12" fill="#4f968d" />
            {/* Head */}
            <ellipse cx="-32" cy="-2" rx="17" ry="14" fill="#6cb49a" />
            <circle cx="-36" cy="-5" r="3.5" fill="#18322c" />
            <circle cx="-37" cy="-6" r="1.3" fill="#ffffff" />
            <path d="M-44 2 Q-36 7 -28 3" stroke="#18322c" strokeWidth="1.8" fill="none" strokeLinecap="round" />
          </g>
          {/* Tropical fish */}
          <g transform="translate(46 66)">
            <ellipse cx="0" cy="0" rx="10" ry="6" fill="#f7a343" />
            <polygon points="-10,0 -17,-5 -17,5" fill="#f7a343" />
          </g>
          <g transform="translate(192 64)">
            <ellipse cx="0" cy="0" rx="9" ry="5" fill="#f5cf58" />
            <polygon points="9,0 15,-4 15,4" fill="#f5cf58" />
          </g>
          {/* Bubbles */}
          {[[66, 36, 4], [78, 52, 2.5], [164, 42, 3.5], [174, 28, 2]].map(([x, y, r], i) => (
            <circle key={i} cx={x} cy={y} r={r} fill="none" stroke="#d9fbff" strokeWidth="1.4" opacity="0.8" />
          ))}
        </svg>
      )

    case 'kindergarten-diary':
      return (
        <svg viewBox="0 0 240 180" className="pa-sb-theme-svg" aria-hidden="true">
          <defs>
            <linearGradient id="sb-kd-bg" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#fbe3b5" />
              <stop offset="62%" stopColor="#f5edd8" />
              <stop offset="100%" stopColor="#c5d694" />
            </linearGradient>
          </defs>
          <rect width="240" height="180" fill="url(#sb-kd-bg)" />
          {/* Cozy kindergarten house */}
          <rect x="46" y="42" width="148" height="92" rx="6" fill="#fff7e8" stroke="#c89a65" strokeWidth="2.5" />
          <polygon points="36,48 120,10 204,48" fill="#d97b4c" />
          {/* Door & golden bell */}
          <rect x="98" y="68" width="44" height="66" rx="4" fill="#c78b52" />
          <circle cx="120" cy="54" r="6" fill="#f3c64f" />
          {/* Windows */}
          <rect x="60" y="72" width="24" height="24" rx="4" fill="#bce0f5" stroke="#c89a65" strokeWidth="2" />
          <rect x="156" y="72" width="24" height="24" rx="4" fill="#bce0f5" stroke="#c89a65" strokeWidth="2" />
          {/* Cute yellow school backpack & friendly child icon */}
          <g transform="translate(88 112)">
            <rect x="-12" y="14" width="24" height="26" rx="7" fill="#f2c44d" stroke="#b88422" strokeWidth="2" />
            <circle cx="0" cy="2" r="14" fill="#fce0c8" />
            <path d="M-14 -2 A14 14 0 0 1 14 -2 Z" fill="#f5c644" />
            <circle cx="-5" cy="2" r="1.8" fill="#3a281d" />
            <circle cx="5" cy="2" r="1.8" fill="#3a281d" />
            <path d="M-3 7 Q0 10 3 7" stroke="#c66b59" strokeWidth="1.6" fill="none" strokeLinecap="round" />
          </g>
          {/* Little toy car */}
          <g transform="translate(178 144)">
            <rect x="-14" y="-6" width="28" height="12" rx="4" fill="#5da6e0" />
            <rect x="-8" y="-12" width="16" height="8" rx="3" fill="#8cc5f2" />
            <circle cx="-8" cy="7" r="4" fill="#3b3632" />
            <circle cx="8" cy="7" r="4" fill="#3b3632" />
          </g>
          {/* Flowers */}
          {[[26, 152, '#f0907e'], [44, 158, '#f5cc5b'], [214, 156, '#f0907e']].map(([x, y, c], i) => (
            <circle key={i} cx={x as number} cy={y as number} r="6" fill={c as string} />
          ))}
        </svg>
      )

    default:
      return (
        <svg viewBox="0 0 240 180" className="pa-sb-theme-svg" aria-hidden="true">
          <defs>
            <linearGradient id="sb-cu-bg" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#3a2a1d" />
              <stop offset="100%" stopColor="#6b4e31" />
            </linearGradient>
          </defs>
          <rect width="240" height="180" fill="url(#sb-cu-bg)" />
          {/* Open glowing storybook */}
          <path d="M44 128 Q82 114 120 128 Q158 114 196 128 L196 66 Q158 54 120 68 Q82 54 44 66 Z" fill="#f7ebd4" stroke="#c89a56" strokeWidth="2.5" />
          <line x1="120" y1="68" x2="120" y2="128" stroke="#c89a56" strokeWidth="2" />
          {/* Floating golden stars */}
          {[[78, 42, 4], [120, 28, 5.5], [162, 44, 4], [100, 50, 2.5], [142, 52, 2.5]].map(([x, y, r], i) => (
            <circle key={i} cx={x} cy={y} r={r} fill="#f7d37c" />
          ))}
        </svg>
      )
  }
}
