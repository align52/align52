// Pure rules for Align52's tab notices (Option C, "no lines"): every message that used to sit above or below a
// terminal becomes a single key on its tab, ordered by urgency, with its full content, warnings and actions on demand.
// Kept DOM-free so Node tests verify priority, labels, tones, attention and sidebar words directly.
import type { BringStep } from './agent-bring.ts';
import type { SignInRun } from './agent-signin.ts';
import type { PageStrip } from './strips.ts';

export type NoticeTone = 'asks' | 'failed' | 'done' | 'info' | 'quiet' | 'tag';

export interface SidebarNote {
  words: string;
  compact: string;
  tone: 'asks' | 'failed' | 'working';
}

export interface NoticeMeta {
  priority: number;
  label: string;
  tone: NoticeTone;
  /** True when the person must act for something to go on: pane attention ring + sidebar words. */
  attention: boolean;
  /** True when an off-screen tab with this notice lights the tab strip's overflow cue. */
  overflowAttn: boolean;
  sidebar?: SidebarNote;
}

export const NOTICE_PRIORITY = {
  openError: 10,
  full: 11,
  setupFailed: 12,
  pendingSandboxFailed: 13,
  sandboxAsk: 20,
  pageAsks: 21,
  pagePortBusy: 22,
  pageUnreached: 23,
  signInAsks: 24,
  signInPastes: 25,
  pagePaste: 26,
  previewLink: 27,
  resultConflict: 30,
  resultDiscardFailed: 31,
  bringFailed: 32,
  refused: 33,
  sandboxEndFailed: 34,
  pageDuringSignIn: 39,
  signInSigning: 40,
  setupInstalling: 41,
  setupChecking: 42,
  bringBringing: 43,
  resultDiscarding: 44,
  sandboxEnding: 45,
  bringOffer: 50,
  bringKeyNeeded: 51,
  pageHeld: 52,
  pageOffline: 53,
  resultUnheard: 54,
  resultPending: 55,
  resultKept: 56,
  resultDiscarded: 57,
  devServer: 60,
  pendingSandbox: 61,
  pageOpened: 65,
  pageStopped: 66,
  signInDone: 67,
  bringDone: 68,
  keptSignIn: 69,
  drive: 70,
  sandboxActive: 90,
} as const;

export function sandboxStopWords(stopReason?: string | null): string {
  if (!stopReason) return 'Low disk';
  if (/less than 5 GB/i.test(stopReason)) return 'Low disk';
  if (/free space could not be read/i.test(stopReason)) return 'Disk check failed';
  if (/previous version/i.test(stopReason)) return 'Disk limit';
  return 'Sandbox stopped';
}

export type PageKind = 'asks' | 'port-busy' | 'held' | 'opened' | 'paste' | 'offline' | 'unreached' | 'stopped';

export function pageKindOf(strip: PageStrip, asks: boolean): PageKind {
  if (asks || strip.ask) return 'asks';
  if (strip.address) return 'held';
  if (strip.title.startsWith('The answer from ')) return 'unreached';
  if (strip.tone === 'asks' && strip.keep) return 'port-busy';
  if (strip.title.startsWith('Pages from ')) return 'stopped';
  if (strip.keep) return 'paste';
  if (strip.sub.includes('which has no network')) return 'offline';
  return 'opened';
}

export function pageNoticeMeta(strip: PageStrip, asks: boolean, duringSignIn = false): NoticeMeta {
  const kind = pageKindOf(strip, asks);
  const host = strip.host || strip.said?.host || '';
  switch (kind) {
    case 'asks':
      return {
        priority: NOTICE_PRIORITY.pageAsks,
        label: 'Review page',
        tone: 'asks',
        attention: true,
        overflowAttn: true,
        sidebar: { words: host ? `Opens ${host}` : 'Asks for page', compact: 'Page', tone: 'asks' },
      };
    case 'port-busy':
      return {
        priority: NOTICE_PRIORITY.pagePortBusy,
        label: 'Port in use',
        tone: 'asks',
        attention: true,
        overflowAttn: true,
        sidebar: { words: 'Port in use', compact: 'Port', tone: 'asks' },
      };
    case 'unreached':
      return {
        priority: NOTICE_PRIORITY.pageUnreached,
        label: 'Answer lost',
        tone: 'failed',
        attention: true,
        overflowAttn: true,
        sidebar: { words: 'Answer lost', compact: 'Failed', tone: 'failed' },
      };
    case 'paste':
      return {
        priority: NOTICE_PRIORITY.pagePaste,
        label: 'Paste code',
        tone: 'asks',
        attention: true,
        overflowAttn: true,
        sidebar: { words: 'Paste code', compact: 'Code', tone: 'asks' },
      };
    case 'held':
      return {
        priority: duringSignIn ? NOTICE_PRIORITY.pageDuringSignIn : NOTICE_PRIORITY.pageHeld,
        label: 'Page held',
        tone: 'asks',
        attention: false,
        overflowAttn: false,
      };
    case 'offline':
      return {
        priority: duringSignIn ? NOTICE_PRIORITY.pageDuringSignIn : NOTICE_PRIORITY.pageOffline,
        label: 'No network',
        tone: 'asks',
        attention: false,
        overflowAttn: false,
      };
    case 'stopped':
      return {
        priority: NOTICE_PRIORITY.pageStopped,
        label: 'Auto-open off',
        tone: 'done',
        attention: false,
        overflowAttn: false,
      };
    default:
      return {
        priority: duringSignIn ? NOTICE_PRIORITY.pageDuringSignIn : NOTICE_PRIORITY.pageOpened,
        label: 'Page opened',
        tone: 'done',
        attention: false,
        overflowAttn: false,
      };
  }
}

export function signInNoticeMeta(run: Pick<SignInRun, 'phase' | 'pastes'> | undefined): NoticeMeta {
  if (!run) {
    return {
      priority: NOTICE_PRIORITY.signInAsks,
      label: 'Sign in',
      tone: 'asks',
      attention: true,
      overflowAttn: true,
      sidebar: { words: 'Sign in', compact: 'Sign in', tone: 'asks' },
    };
  }
  if (run.phase === 'signing') {
    if (run.pastes) {
      return {
        priority: NOTICE_PRIORITY.signInPastes,
        label: 'Paste code',
        tone: 'asks',
        attention: true,
        overflowAttn: true,
        sidebar: { words: 'Paste code', compact: 'Code', tone: 'asks' },
      };
    }
    return {
      priority: NOTICE_PRIORITY.signInSigning,
      label: 'Signing in…',
      tone: 'info',
      attention: false,
      overflowAttn: false,
      sidebar: { words: 'Signing in', compact: 'Signing', tone: 'working' },
    };
  }
  if (run.phase === 'signed-in') {
    return {
      priority: NOTICE_PRIORITY.signInDone,
      label: 'Signed in',
      tone: 'done',
      attention: false,
      overflowAttn: false,
    };
  }
  const timedOut = run.phase === 'timed-out';
  return {
    priority: NOTICE_PRIORITY.signInAsks,
    label: timedOut ? 'Sign-in timed out' : 'Sign-in ended',
    tone: 'failed',
    attention: true,
    overflowAttn: true,
    sidebar: { words: timedOut ? 'Sign-in timed out' : 'Sign-in ended', compact: 'Failed', tone: 'failed' },
  };
}

export function bringNoticeMeta(step: BringStep): NoticeMeta {
  switch (step.phase) {
    case 'offer':
      return {
        priority: NOTICE_PRIORITY.bringOffer,
        label: 'Bring setup',
        tone: 'asks',
        attention: false,
        overflowAttn: true,
      };
    case 'bringing':
      return {
        priority: NOTICE_PRIORITY.bringBringing,
        label: 'Copying setup…',
        tone: 'info',
        attention: false,
        overflowAttn: false,
        sidebar: { words: 'Copying setup', compact: 'Copying', tone: 'working' },
      };
    case 'done':
      if (step.view.key) {
        return {
          priority: NOTICE_PRIORITY.bringKeyNeeded,
          label: 'Key needed',
          tone: 'asks',
          attention: false,
          overflowAttn: true,
        };
      }
      return {
        priority: NOTICE_PRIORITY.bringDone,
        label: 'Setup copied',
        tone: 'done',
        attention: false,
        overflowAttn: false,
      };
    case 'failed':
      return {
        priority: NOTICE_PRIORITY.bringFailed,
        label: step.partly ? 'Partial copy' : 'Copy failed',
        tone: 'failed',
        attention: false,
        overflowAttn: true,
        sidebar: { words: step.partly ? 'Partial copy' : 'Copy failed', compact: 'Failed', tone: 'failed' },
      };
  }
}

export function setupNoticeMeta(phase: 'installing' | 'checking' | 'failed'): NoticeMeta {
  if (phase === 'installing') {
    return {
      priority: NOTICE_PRIORITY.setupInstalling,
      label: 'Installing…',
      tone: 'info',
      attention: false,
      overflowAttn: false,
      sidebar: { words: 'Installing', compact: 'Install', tone: 'working' },
    };
  }
  if (phase === 'checking') {
    return {
      priority: NOTICE_PRIORITY.setupChecking,
      label: 'Checking…',
      tone: 'info',
      attention: false,
      overflowAttn: false,
      sidebar: { words: 'Checking', compact: 'Check', tone: 'working' },
    };
  }
  return {
    priority: NOTICE_PRIORITY.setupFailed,
    label: 'Install failed',
    tone: 'failed',
    attention: false,
    overflowAttn: true,
    sidebar: { words: 'Install failed', compact: 'Failed', tone: 'failed' },
  };
}

export function resultNoticeMeta(opts: {
  conflict: boolean;
  discardFailed: boolean;
  discarding: boolean;
  unheard: boolean;
  changes: string;
}): NoticeMeta {
  if (opts.conflict) {
    return {
      priority: NOTICE_PRIORITY.resultConflict,
      label: 'Merge conflict',
      tone: 'failed',
      attention: false,
      overflowAttn: true,
      sidebar: { words: 'Merge conflict', compact: 'Conflict', tone: 'failed' },
    };
  }
  if (opts.discardFailed) {
    return {
      priority: NOTICE_PRIORITY.resultDiscardFailed,
      label: 'Discard failed',
      tone: 'failed',
      attention: false,
      overflowAttn: true,
      sidebar: { words: 'Discard failed', compact: 'Failed', tone: 'failed' },
    };
  }
  if (opts.discarding) {
    return {
      priority: NOTICE_PRIORITY.resultDiscarding,
      label: 'Discarding…',
      tone: 'info',
      attention: false,
      overflowAttn: false,
      sidebar: { words: 'Discarding…', compact: 'Discard', tone: 'working' },
    };
  }
  if (opts.unheard) {
    return {
      priority: NOTICE_PRIORITY.resultUnheard,
      label: 'No outcome',
      tone: 'asks',
      attention: false,
      overflowAttn: false,
    };
  }
  if (opts.changes === 'kept') {
    return {
      priority: NOTICE_PRIORITY.resultKept,
      label: 'Changes kept',
      tone: 'quiet',
      attention: false,
      overflowAttn: false,
    };
  }
  if (opts.changes === 'discarded') {
    return {
      priority: NOTICE_PRIORITY.resultDiscarded,
      label: 'Discarded',
      tone: 'quiet',
      attention: false,
      overflowAttn: false,
    };
  }
  return {
    priority: NOTICE_PRIORITY.resultPending,
    label: 'Review changes',
    tone: 'quiet',
    attention: false,
    overflowAttn: false,
  };
}

export function sortNotices<T extends { priority: number }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => a.priority - b.priority);
}

/** Tracks open tab-notice popovers so timed notices wait until the person finishes reading. */
const openPopovers = new Set<string>();
const deferredExpiries: (() => void)[] = [];

export function setNoticePopoverOpen(tabId: string, open: boolean) {
  if (open) {
    openPopovers.add(tabId);
  } else {
    openPopovers.delete(tabId);
    if (!openPopovers.size && deferredExpiries.length) {
      const pending = deferredExpiries.splice(0);
      for (const run of pending) run();
    }
  }
}

export function runOrDeferNoticeExpiry(run: () => void) {
  if (!openPopovers.size) run();
  else deferredExpiries.push(run);
}
