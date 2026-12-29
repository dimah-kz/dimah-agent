// The same 1 : 0.545 projection as the server in the hero.
const plate =
  "M-10 -59 Q0 -64.5 10 -59 L108 -5.5 Q118 0 108 5.5 L10 59 Q0 64.5 -10 59 L-108 5.5 Q-118 0 -108 -5.5Z";
const rim =
  "M-113 0 Q-113 2.75 -108 5.5 L-10 59 Q0 64.5 10 59 L108 5.5 Q113 2.75 113 0";
const cap =
  "M-10 -41 Q0 -46.45 10 -41 L74 -6 Q85 0 74 6 L10 41 Q0 46.45 -10 41 L-74 6 Q-85 0 -74 -6Z";
const legend =
  "M0 30V17Q0 5 15 0V6Q8 9 8 16H16V30ZM23 30V17Q23 5 38 0V6Q31 9 31 16H39V30Z";

export function QuoteKey() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 400 270"
      fill="none"
      className="text-muted-foreground dark:brightness-90"
    >
      <defs>
        <pattern
          id="key-grid"
          width="64"
          height="34.88"
          patternUnits="userSpaceOnUse"
        >
          <path
            d="M0 0 64 34.88M64 0 0 34.88"
            stroke="currentColor"
            strokeOpacity=".2"
            strokeWidth=".8"
          />
        </pattern>
        <radialGradient id="key-fade">
          <stop offset=".36" stopColor="white" />
          <stop offset="1" stopColor="white" stopOpacity="0" />
        </radialGradient>
        <mask id="key-mask">
          <rect width="400" height="270" fill="url(#key-fade)" />
        </mask>
        <linearGradient id="key-edge">
          <stop stopColor="#deddd8" />
          <stop offset=".05" stopColor="#fafaf8" />
          <stop offset=".47" stopColor="#eeedea" />
          <stop offset=".53" stopColor="#cbc9c4" />
          <stop offset=".96" stopColor="#deddd9" />
          <stop offset="1" stopColor="#bbb9b3" />
        </linearGradient>
        <linearGradient id="key-sides">
          <stop stopColor="#e44408" />
          <stop offset=".09" stopColor="#ff6926" />
          <stop offset=".44" stopColor="#ff5916" />
          <stop offset=".49" stopColor="#ff7339" />
          <stop offset=".55" stopColor="#da3b00" />
          <stop offset=".92" stopColor="#ed4b07" />
          <stop offset="1" stopColor="#c93904" />
        </linearGradient>
        <linearGradient id="key-top" x2="0.4" y2="1">
          <stop stopColor="#ff5614" />
          <stop offset="1" stopColor="#ff8346" />
        </linearGradient>
        <filter id="key-shadow" x="-40%" y="-50%" width="180%" height="210%">
          <feGaussianBlur stdDeviation="9" />
        </filter>
      </defs>
      <rect
        width="400"
        height="270"
        fill="url(#key-grid)"
        mask="url(#key-mask)"
      />
      <path
        d="M59 105h10m-5-5v10m252 69h8m-4-4v8M92 192h8m-4-4v8M299 70h10m-5-5v10"
        stroke="currentColor"
        opacity=".5"
      />
      <g transform="translate(200 149)">
        <path
          d={plate}
          transform="translate(0 26)"
          fill="#211913"
          opacity=".24"
          filter="url(#key-shadow)"
        />
        <path
          d={`${rim} v15 q0 2.75 -5 5.5 L10 74 Q0 79.5 -10 74 L-108 20.5 Q-113 17.75 -113 15Z`}
          fill="url(#key-edge)"
          stroke="#a9a8a4"
        />
        <path d={plate} fill="#fbfaf8" stroke="#bab8b4" />
        <path d={rim} transform="translate(0 1)" stroke="white" />
        <path
          d={rim}
          transform="translate(0 12)"
          stroke="#86847e"
          opacity=".45"
        />
        <path
          d={plate}
          transform="scale(.91)"
          fill="#716a64"
          stroke="#dad8d4"
          strokeWidth="3"
        />
        <path
          d="m-86 24 12 6.5"
          stroke="#ff591e"
          strokeWidth="3.5"
          strokeLinecap="round"
        />
      </g>
      <g transform="translate(200 94)">
        <path
          d="M-79.5 0 79.5 0 97 48 Q99 54 91 58 L10 102 Q0 107.5 -10 102 L-91 58 Q-99 54 -97 48Z"
          fill="url(#key-sides)"
          stroke="#df4509"
        />
        <path d={cap} fill="url(#key-top)" stroke="#ff5819" />
        <path d={cap} transform="translate(0 1) scale(.98)" stroke="#ffb78e" />
        <g transform="matrix(1.05 .572 -1.05 .572 0 -21)">
          <path d={legend} fill="#d74505" transform="translate(-1 -1)" />
          <path d={legend} fill="#fffaf5" />
        </g>
      </g>
    </svg>
  );
}
