import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { protocol } from 'electron';
import type { WorkspaceStore } from './storage/workspace-store';

export const PREVIEW_SCHEME = 'oneark-preview';

/**
 * Isolated CSP for rendered user HTML documents:
 * - Allows inline styles & inline scripts inside self-contained HTML reports
 *   so interactive tabs, anchors, and charts work normally.
 * - Combined with `<iframe sandbox="allow-scripts">` (NO allow-same-origin),
 *   the iframe runs in an opaque origin with zero access to window.oneark or parent DOM.
 * - Blocks outbound XHR/fetch/form exfiltration via connect-src 'none' and form-action 'none'.
 */
const HTML_PREVIEW_CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline' data:",
  "script-src 'unsafe-inline'",
  "img-src data: blob: https:",
  "font-src data:",
  "connect-src 'none'",
  "form-action 'none'",
].join('; ');

const SVG_PREVIEW_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:;";

export function registerPreviewScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: PREVIEW_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
        corsEnabled: true,
      },
    },
  ]);
}

const IFRAME_SCROLL_BRIDGE = `<script>(function(){try{var p=window.parent;var s=document.createElement('style');s.textContent='img{cursor:zoom-in;}a[href]{cursor:pointer;}html{scroll-behavior:auto!important;scroll-padding-top:116px;}*,*::before,*::after{backdrop-filter:none!important;-webkit-backdrop-filter:none!important;}body.oneark-scrolling{pointer-events:none!important;}';(document.head||document.documentElement).appendChild(s);var basePt=document.body?(parseFloat(getComputedStyle(document.body).paddingTop)||0):0;var im=location.search.match(/[?&]inset=(\\d+)/);var initInset=im?Number(im[1]):0;if(initInset>0&&document.body){document.body.style.paddingTop=(basePt+initInset)+'px';}var barEl=document.getElementById('bar');if(barEl&&barEl.getBoundingClientRect().height<=10){barEl.style.contain='strict';}var scrollIdleTimer=0;function markScrolling(){if(document.body&&!document.body.classList.contains('oneark-scrolling'))document.body.classList.add('oneark-scrolling');if(scrollIdleTimer)clearTimeout(scrollIdleTimer);scrollIdleTimer=setTimeout(function(){scrollIdleTimer=0;if(document.body)document.body.classList.remove('oneark-scrolling');},130);}window.addEventListener('message',function(e){if(e.data&&e.data.type==='oneark-set-inset'&&typeof e.data.px==='number'&&document.body){document.body.style.paddingTop=(basePt+Math.max(0,e.data.px))+'px';}});var lastSt=0,anchor=0,dir=0,hidden=false,scrolled=false,raf=0,pendingEl=null;var hasParent=Boolean(p&&p!==window);function emitState(nextHidden,nextScrolled){if(!hasParent)return;if(nextHidden===hidden&&nextScrolled===scrolled)return;hidden=nextHidden;scrolled=nextScrolled;p.postMessage({type:'oneark-iframe-header',hidden:nextHidden,scrolled:nextScrolled},'*');}function step(){raf=0;var el=pendingEl;var st=el?(el.scrollTop||0):(window.scrollY||document.documentElement.scrollTop||0);if(st<=28){lastSt=st;anchor=st;dir=0;emitState(false,false);return;}var d=st-lastSt;if(Math.abs(d)<2){emitState(hidden,true);return;}var nd=d>0?1:-1;if(nd!==dir){dir=nd;anchor=lastSt;}var moved=Math.abs(st-anchor);var nextHidden=hidden;if(nd===1&&st>64&&moved>=28){nextHidden=true;}else if(nd===-1&&moved>=18){nextHidden=false;}emitState(nextHidden,true);lastSt=st;}function sched(el){markScrolling();pendingEl=el;if(!raf)raf=requestAnimationFrame(step);}window.addEventListener('scroll',function(){sched(null);},{passive:true});document.addEventListener('scroll',function(e){var el=e.target;if(el&&el!==document&&typeof el.scrollTop==='number')sched(el);},{passive:true,capture:true});function handleAnchorEvent(e,isMiddle){if(!hasParent)return false;var a=e.target&&e.target.closest?e.target.closest('a[href]'):null;if(!a)return false;var raw=(a.getAttribute('href')||'').trim();if(!raw||/^javascript:/i.test(raw)){e.preventDefault();return true;}if(raw.charAt(0)==='#'){e.preventDefault();if(raw==='#'){window.scrollTo({top:0,behavior:'smooth'});return true;}var rawId=raw.slice(1);var id=rawId;try{id=decodeURIComponent(rawId);}catch(_){}var target=document.getElementById(id)||document.getElementsByName(id)[0];if(target)target.scrollIntoView({behavior:'smooth',block:'start'});return true;}e.preventDefault();e.stopPropagation();p.postMessage({type:'oneark-iframe-link',href:raw,title:(a.textContent||a.getAttribute('title')||'').trim().slice(0,120),newTab:Boolean(isMiddle||e.metaKey||e.ctrlKey)},'*');return true;}document.addEventListener('click',function(e){if(!hasParent)return;if(handleAnchorEvent(e,false))return;var img=e.target&&e.target.closest?e.target.closest('img'):null;if(!img||!img.src)return;if(img.closest('a[href]'))return;if((img.naturalWidth||img.width||0)<48)return;e.preventDefault();p.postMessage({type:'oneark-iframe-image',src:img.currentSrc||img.src,alt:img.alt||''},'*');},true);document.addEventListener('auxclick',function(e){if(e.button===1)handleAnchorEvent(e,true);},true);}catch(_){}})();</script>`;

function injectScrollBridge(html: string): string {
  const closeBody = html.lastIndexOf('</body>');
  if (closeBody !== -1) {
    return `${html.slice(0, closeBody)}${IFRAME_SCROLL_BRIDGE}${html.slice(closeBody)}`;
  }
  return `${html}\n${IFRAME_SCROLL_BRIDGE}`;
}

export function registerPreviewProtocol(store: WorkspaceStore): void {
  protocol.handle(PREVIEW_SCHEME, (request) => {
    try {
      const url = new URL(request.url);
      const segments = url.pathname.replace(/^\/+/, '').split('/');
      const assetId = decodeURIComponent(segments[0] ?? '');
      if (!assetId) {
        return new Response('Bad Request', { status: 400 });
      }

      if (url.hostname === 'doc') {
        const html = store.getDocHtmlPreview(assetId);
        if (html === null) {
          return new Response('Not Found', { status: 404 });
        }
        return new Response(injectScrollBridge(html), {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': HTML_PREVIEW_CSP,
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }

      if (url.hostname === 'brief') {
        const html = store.getBriefHtmlPreview(assetId);
        if (html === null) {
          return new Response('Not Found', { status: 404 });
        }
        return new Response(injectScrollBridge(html), {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': HTML_PREVIEW_CSP,
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'no-store',
          },
        });
      }

      if (url.hostname === 'media') {
        const media = store.getDocMediaFile(assetId);
        if (!media) {
          return new Response('Not Found', { status: 404 });
        }
        let stat: fs.Stats;
        try {
          stat = fs.statSync(media.absPath);
        } catch {
          return new Response('Not Found', { status: 404 });
        }
        if (!stat.isFile()) {
          return new Response('Not Found', { status: 404 });
        }
        const totalSize = stat.size;
        const fileName = path.basename(media.absPath);
        const headers: Record<string, string> = {
          'Content-Type': media.mimeType,
          'Accept-Ranges': 'bytes',
          'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(fileName)}`,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
        };
        if (media.isSvg) {
          headers['Content-Security-Policy'] = SVG_PREVIEW_CSP;
        }

        const rangeHeader = request.headers.get('range');
        if (rangeHeader && totalSize > 0) {
          const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
          if (!match || (match[1] === '' && match[2] === '')) {
            return new Response(null, {
              status: 416,
              headers: { ...headers, 'Content-Range': `bytes */${totalSize}` },
            });
          }
          let start: number;
          let end: number;
          if (match[1] === '') {
            const suffixLen = Number(match[2]);
            start = Math.max(0, totalSize - suffixLen);
            end = totalSize - 1;
          } else if (match[2] === '') {
            start = Number(match[1]);
            end = totalSize - 1;
          } else {
            start = Number(match[1]);
            end = Math.min(totalSize - 1, Number(match[2]));
          }
          if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalSize || end < start) {
            return new Response(null, {
              status: 416,
              headers: { ...headers, 'Content-Range': `bytes */${totalSize}` },
            });
          }
          headers['Content-Range'] = `bytes ${start}-${end}/${totalSize}`;
          headers['Content-Length'] = String(end - start + 1);
          if (request.method === 'HEAD') {
            return new Response(null, { status: 206, headers });
          }
          const stream = fs.createReadStream(media.absPath, { start, end });
          return new Response(Readable.toWeb(stream) as unknown as BodyInit, { status: 206, headers });
        }

        headers['Content-Length'] = String(totalSize);
        if (request.method === 'HEAD' || totalSize === 0) {
          return new Response(totalSize === 0 ? new Uint8Array(0) : null, { status: 200, headers });
        }
        if (totalSize <= 64 * 1024) {
          return new Response(fs.readFileSync(media.absPath), { status: 200, headers });
        }
        const stream = fs.createReadStream(media.absPath);
        return new Response(Readable.toWeb(stream) as unknown as BodyInit, { status: 200, headers });
      }

      return new Response('Not Found', { status: 404 });
    } catch {
      return new Response('Invalid Preview Request', { status: 400 });
    }
  });
}
