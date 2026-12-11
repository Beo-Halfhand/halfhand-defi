// The PayDay wordmark: block letters, capital P and D, two matching angular
// Ys whose tails drop below the baseline in a lighter shade. Drawn as strokes
// on a 100-unit cap height so it renders the same in every browser and font.

const SW = 17; // stroke width

/** "y" at x offset `x`: two straight arms; the right one runs on below the baseline as the tail. */
function Y({ x }: { x: number }) {
  // Right arm from (50,36) through the join (28,84), on to the tail's end.
  const at = (y: number) => 50 - (22 * (y - 36)) / 48;
  return (
    <g transform={`translate(${x} 0)`}>
      <path d={`M6 36 L28 84`} />
      <path d={`M50 36 L${at(100).toFixed(2)} 100`} />
      <path d={`M${at(100).toFixed(2)} 100 L${at(138).toFixed(2)} 138`} style={{ stroke: "var(--tail-color, #9bb7ee)" }} />
    </g>
  );
}

const P = ({ x }: { x: number }) => (
  <g transform={`translate(${x} 0)`}>
    <path d="M8.5 0 V100" />
    <path d="M8.5 8.5 H44 L56 20.5 V43.5 L44 55.5 H8.5" />
  </g>
);

const A = ({ x }: { x: number }) => (
  <g transform={`translate(${x} 0)`}>
    <path d="M43.5 36 V100" />
    <path d="M4 44.5 H43.5" />
    <path d="M43.5 66.5 H17 L8.5 75 V83 L17 91.5 H43.5" />
  </g>
);

const D = ({ x }: { x: number }) => (
  <g transform={`translate(${x} 0)`}>
    <path d="M8.5 0 V100" />
    <path d="M8.5 8.5 H43 L59.5 25 V75 L43 91.5 H8.5" />
  </g>
);

export function Wordmark({ className = "wordmark" }: { className?: string }) {
  return (
    <svg className={className} viewBox="-2 -2 406 152" role="img" aria-label="PayDay" xmlns="http://www.w3.org/2000/svg">
      <title>PayDay</title>
      <g fill="none" stroke="currentColor" strokeWidth={SW} strokeLinejoin="miter" strokeLinecap="butt">
        <P x={0} />
        <A x={74} />
        <Y x={136} />
        <D x={204} />
        <A x={284} />
        <Y x={346} />
      </g>
    </svg>
  );
}
