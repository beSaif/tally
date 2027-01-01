/**
 * Line icons (spec §2.3). `mic`, `cam` and `ok` are the design page's exact paths; the rest follow
 * the same style (24px box, 1.8 stroke, round caps). Decorative: buttons carry the aria-label.
 */
import type { ComponentChildren } from 'preact';

function Line({ children, width = 1.8 }: { children: ComponentChildren; width?: number }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={width} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
      {children}
    </svg>
  );
}

export function IconMic() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true" focusable="false">
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" />
    </svg>
  );
}

export function IconCam() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true" focusable="false">
      <path d="M3.5 8h3.2l1.6-2.5h7.4L17.3 8h3.2v11h-17z" />
      <circle cx="12" cy="13" r="3.4" />
    </svg>
  );
}

export function IconOk() {
  return (
    <svg viewBox="0 0 12 12" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
      <path d="M2.5 6.2 5 8.5l4.5-5" />
    </svg>
  );
}

export function IconSend() {
  return (
    <Line>
      <path d="M12 19.5V5M5.8 11.2 12 5l6.2 6.2" />
    </Line>
  );
}

export function IconBack() {
  return (
    <Line>
      <path d="M14.5 5.5 8 12l6.5 6.5" />
    </Line>
  );
}

export function IconGear() {
  return (
    <Line width={1.6}>
      <path d="M9.63 5.84 10.07 3.62H13.93L14.37 5.84 14.68 5.97 16.56 4.71 19.29 7.44 18.03 9.32 18.16 9.63 20.38 10.07V13.93L18.16 14.37 18.03 14.68 19.29 16.56 16.56 19.29 14.68 18.03 14.37 18.16 13.93 20.38H10.07L9.63 18.16 9.32 18.03 7.44 19.29 4.71 16.56 5.97 14.68 5.84 14.37 3.62 13.93V10.07L5.84 9.63 5.97 9.32 4.71 7.44 7.44 4.71 9.32 5.97Z" />
      <circle cx="12" cy="12" r="3" />
    </Line>
  );
}

export function IconClose() {
  return (
    <Line>
      <path d="M6.5 6.5 17.5 17.5M17.5 6.5 6.5 17.5" />
    </Line>
  );
}

export function IconTrash() {
  return (
    <Line width={1.6}>
      <path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.9 12.5h9.2L17.5 7M10.2 10.5v5.5M13.8 10.5v5.5" />
    </Line>
  );
}

export function IconBell() {
  return (
    <Line width={1.6}>
      <path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15zM10 20.5a2 2 0 0 0 4 0" />
    </Line>
  );
}

export function IconPlus() {
  return (
    <Line>
      <path d="M12 5.5v13M5.5 12h13" />
    </Line>
  );
}

export function IconChevronRight() {
  return (
    <Line>
      <path d="M9.5 6.5 15 12l-5.5 5.5" />
    </Line>
  );
}

export function IconChevronLeft() {
  return (
    <Line>
      <path d="M14.5 6.5 9 12l5.5 5.5" />
    </Line>
  );
}

/** A bill that comes back: two arrows chasing each other. */
export function IconRepeat() {
  return (
    <Line>
      <path d="M16.5 3.5 19.5 6.5l-3 3M4.5 11V9.5a3 3 0 0 1 3-3h12M7.5 20.5l-3-3 3-3M19.5 13v1.5a3 3 0 0 1-3 3h-12" />
    </Line>
  );
}

export function IconChat() {
  return (
    <Line width={1.6}>
      <path d="M5 5.5h14a1.5 1.5 0 0 1 1.5 1.5v8.5a1.5 1.5 0 0 1-1.5 1.5h-7l-4.5 3.5V17H5a1.5 1.5 0 0 1-1.5-1.5V7A1.5 1.5 0 0 1 5 5.5Z" />
    </Line>
  );
}

export function IconCalendar() {
  return (
    <Line width={1.6}>
      <rect x="4" y="5.5" width="16" height="15" rx="2" />
      <path d="M8 3.5v4M16 3.5v4M4 10h16" />
    </Line>
  );
}

export function IconStop() {
  return (
    <Line>
      <rect x="7" y="7" width="10" height="10" rx="1.5" />
    </Line>
  );
}

// ---- I2 Receipt, the app icon (16×16 pixel grid, spec §2.3) ----
const RECEIPT = [
  '................',
  '...WWWWWWWWWW...',
  '...WWWWWWWWWW...',
  '...WKKKKKWWWW...',
  '...WWWWWWWWWW...',
  '...WKKKWWWKKW...',
  '...WWWWWWWWWW...',
  '...WKKKKWWWKW...',
  '...WWWWWWWWWW...',
  '...WOOOOOOOOW...',
  '...WOOOOOOOOW...',
  '...WWWWWWWWWW...',
  '...WWWWWWWWWW...',
  '...WWWWWWWWWW...',
  '...W.W.W.W.W....',
  '................',
];

/** One path per colour, horizontal runs merged so no hairline seams show at small sizes. */
function runs(color: string): string {
  let d = '';
  RECEIPT.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (row[x] !== color) {
        x++;
        continue;
      }
      const start = x;
      while (x < row.length && row[x] === color) x++;
      d += `M${start} ${y}h${x - start}v1h${start - x}z`;
    }
  });
  return d;
}

const WHITE = runs('W');
const ORANGE = runs('O');

export function ReceiptGlyph() {
  return (
    <svg viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true" focusable="false">
      <rect width="16" height="16" fill="#0B0B0B" />
      <path d={WHITE} fill="#FFFFFF" />
      <path d={ORANGE} fill="#FF4F00" />
    </svg>
  );
}

/* ---- sidebar icons (desktop shell): 1.6 stroke, same 24px box ---- */

export function IconGrid() {
  return (
    <Line width={1.6}>
      <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" />
      <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" />
      <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" />
      <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" />
    </Line>
  );
}

export function IconList() {
  return (
    <Line width={1.6}>
      <path d="M9 6.5h11M9 12h11M9 17.5h11" />
      <path d="M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01" stroke-width="2.2" />
    </Line>
  );
}

/** A shopping basket (Groceries). */
export function IconBasket() {
  return (
    <Line width={1.6}>
      <path d="M3.5 10h17l-1.6 9H5.1z" />
      <path d="M8 10l3-5.5M16 10l-3-5.5M9.5 13.5v2.5M14.5 13.5v2.5" />
    </Line>
  );
}

export function IconChart() {
  return (
    <Line width={1.6}>
      <path d="M4 4v16h16" />
      <path d="m8 15 3.5-4.5 3 2.5L19 8" />
    </Line>
  );
}

export function IconFile() {
  return (
    <Line width={1.6}>
      <path d="M6.5 3.5h7l4 4v13h-11z" />
      <path d="M13.5 3.5v4h4M9.5 12.5h5M9.5 16h5" />
    </Line>
  );
}

/** Money coming back: a coin with an arrow returning to it (the "Owed to you" page). */
export function IconOwed() {
  return (
    <Line width={1.6}>
      <circle cx="12" cy="12" r="7.5" />
      <path d="M12 8.5v7M14.2 9.9c-.4-.6-1.2-1-2.2-1-1.3 0-2.2.7-2.2 1.6 0 2.1 4.6 1 4.6 3.2 0 .9-1 1.6-2.4 1.6-1 0-1.9-.4-2.3-1.1" />
    </Line>
  );
}

export function IconCheckWeek() {
  return (
    <Line width={1.6}>
      <rect x="4" y="5" width="16" height="15" rx="2.5" />
      <path d="M4 9.5h16M8.5 3v4M15.5 3v4" />
      <path d="m9 14.5 2 2 4-4" />
    </Line>
  );
}

export function IconSidebar() {
  return (
    <Line width={1.6}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <path d="M9.5 4.5v15" />
    </Line>
  );
}

/** The receipt alone, in the accent (Chat's empty screen): its lines and band are cut out of it. */
export function ReceiptMark() {
  return (
    <svg viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true" focusable="false">
      <path d={WHITE} fill="var(--acc)" />
      <path d={ORANGE} fill="var(--acc)" opacity="0.45" />
    </svg>
  );
}

/* ---- round 02: the top buttons and the tab bar (filled, like the tab icons of a native app) ---- */

export function IconMenu() {
  return (
    <Line>
      <path d="M4 7.5h16M4 12h11M4 16.5h7" />
    </Line>
  );
}

/** Three dots: what is rarely needed. */
export function IconMore() {
  return (
    <Line>
      <path d="M5.5 12h.01M12 12h.01M18.5 12h.01" stroke-width="2.6" />
    </Line>
  );
}

export function IconHistory() {
  return (
    <Line>
      <path d="M4 12a8 8 0 1 0 2.4-5.7M4 5v4h4" />
      <path d="M12 8v4.5l3 2" />
    </Line>
  );
}

export function IconCompose() {
  return (
    <Line>
      <path d="M12 4.5H6.5a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V12" />
      <path d="M17.6 3.9a1.6 1.6 0 0 1 2.3 2.3L12.5 13.6l-3 .8.8-3z" />
    </Line>
  );
}

function Fill({ children }: { children: ComponentChildren }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
      {children}
    </svg>
  );
}

export function TabHome() {
  return (
    <Fill>
      <path d="M3.5 10.6 12 3.8l8.5 6.8V19a1.5 1.5 0 0 1-1.5 1.5h-4.2v-5.6H9.2v5.6H5A1.5 1.5 0 0 1 3.5 19z" />
    </Fill>
  );
}

/** Groceries: the basket, filled, its two slots cut out. */
export function TabBasket() {
  return (
    <Fill>
      <path fill-rule="evenodd" d="M10.3 3.7a1 1 0 0 1 1.7.3 1 1 0 0 1 1.7-.3L17 9h3.2a1.2 1.2 0 0 1 1.2 1.4l-1.6 8.3a1.8 1.8 0 0 1-1.8 1.5H6a1.8 1.8 0 0 1-1.8-1.5L2.6 10.4A1.2 1.2 0 0 1 3.8 9H7zM9.3 9h5.4L12 4.9zM8.6 12.4v4.2h1.6v-4.2zM13.8 12.4v4.2h1.6v-4.2z" />
    </Fill>
  );
}

export function TabAnalytics() {
  return (
    <Fill>
      <rect x="4" y="11" width="4" height="9" rx="1.5" />
      <rect x="10" y="5" width="4" height="15" rx="1.5" />
      <rect x="16" y="8.5" width="4" height="11.5" rx="1.5" />
    </Fill>
  );
}

export function TabBills() {
  return (
    <Fill>
      <path d="M7 3.5a1 1 0 0 1 2 0V5h6V3.5a1 1 0 0 1 2 0V5h1.5A2.5 2.5 0 0 1 21 7.5v11a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 18.5v-11A2.5 2.5 0 0 1 5.5 5H7zM5 10v8.5a.5.5 0 0 0 .5.5h13a.5.5 0 0 0 .5-.5V10z" />
    </Fill>
  );
}
