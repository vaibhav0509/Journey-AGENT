// Injected during replay: exposes the widget's own element finder, so replay finds elements exactly as visitors' widgets will.
import { findStep } from '@journey-agent/widget/finder';

declare global {
  interface Window {
    __jaFind?: typeof findStep;
  }
}

window.__jaFind = findStep;
