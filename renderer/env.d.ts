/// <reference types="vite/client" />
import type { OneArkBridge } from '../desktop/preload';

declare global {
  interface Window {
    oneark?: OneArkBridge;
  }
}

export {};
