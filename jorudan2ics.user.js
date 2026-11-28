// ==UserScript==
// @name         jorudan2ics
// @namespace    https://github.com/rotsuya/jorudan2ics
// @version      1.0.1
// @description  ジョルダン乗換案内の検索結果に「iCal」ボタンを追加し、経路を .ics ファイルとしてダウンロードする
// @homepageURL  https://github.com/rotsuya/jorudan2ics
// @updateURL    https://raw.githubusercontent.com/rotsuya/jorudan2ics/main/jorudan2ics.user.js
// @downloadURL  https://raw.githubusercontent.com/rotsuya/jorudan2ics/main/jorudan2ics.user.js
// @match        https://www.jorudan.co.jp/norikae/cgi/nori.cgi*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  const MARK = 'data-jorudan2ics';

  // ---- ジョルダンの「Googleカレンダー」中継ページから予定データを取り出す ----
  // 中継ページ(type=g)には id="dates" / "details" の要素と、
  // google_exec() 内の `googleCalendar.text = '東京→新宿';` が含まれている。
  async function fetchEvent(gcalUrl) {
    const res = await fetch(gcalUrl, { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = await res.text();
    const doc = new DOMParser().parseFromString(html, 'text/html');

    const text = (id) => {
      const el = doc.getElementById(id);
      return el ? el.textContent : '';
    };

    let start = text('ST').trim();
    let end = text('ET').trim();
    if (!start || !end) {
      const dates = text('dates').trim(); // 20261128T092600/20261128T094000
      [start, end] = dates.split('/');
    }
    if (!/^\d{8}T\d{6}$/.test(start || '') || !/^\d{8}T\d{6}$/.test(end || '')) {
      throw new Error('日時を読み取れませんでした（ページ構造が変わった可能性があります）');
    }

    const m = html.match(/googleCalendar\.text\s*=\s*'([^']*)'/);
    const title = m ? m[1] : '移動';
    const details = (text('details') || text('DESC')).replace(/\s+$/, '');

    return { title, start, end, details };
  }

  // ---- iCalendar 生成 ----
  // ジョルダンの日時は日本時間なので、TZID=Asia/Tokyo を付けてそのまま書く。
  // （UTCで書くと、Appleカレンダーが「(23:04GMT)」のように元のタイムゾーンを併記してしまう）
  const VTIMEZONE = [
    'BEGIN:VTIMEZONE',
    'TZID:Asia/Tokyo',
    'BEGIN:STANDARD',
    'DTSTART:19700101T000000',
    'TZOFFSETFROM:+0900',
    'TZOFFSETTO:+0900',
    'TZNAME:JST',
    'END:STANDARD',
    'END:VTIMEZONE',
  ];

  function utcStamp(d) {
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T` +
      `${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
  }

  function escapeText(s) {
    return s
      .replace(/\\/g, '\\\\')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,')
      .replace(/\r\n|\r|\n/g, '\\n');
  }

  // RFC 5545: 1行75オクテットで折り返す（UTF-8の文字境界を壊さない）
  function fold(line) {
    const enc = new TextEncoder();
    const out = [];
    let cur = '';
    let bytes = 0;
    for (const ch of line) {
      const b = enc.encode(ch).length;
      const limit = out.length === 0 ? 75 : 74; // 継続行は先頭スペース1つ分を引く
      if (bytes + b > limit) {
        out.push(cur);
        cur = '';
        bytes = 0;
      }
      cur += ch;
      bytes += b;
    }
    out.push(cur);
    return out.join('\r\n ');
  }

  function buildIcs(ev, pageUrl) {
    const uid = `${ev.start}-${Math.random().toString(36).slice(2)}@jorudan2ics`;
    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//jorudan2ics//JA',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      ...VTIMEZONE,
      'BEGIN:VEVENT',
      `UID:${uid}`,
      `DTSTAMP:${utcStamp(new Date())}`,
      `DTSTART;TZID=Asia/Tokyo:${ev.start}`,
      `DTEND;TZID=Asia/Tokyo:${ev.end}`,
      `SUMMARY:${escapeText(ev.title)}`,
      `DESCRIPTION:${escapeText(ev.details + (pageUrl ? `\n\n${pageUrl}` : ''))}`,
      pageUrl ? `URL:${pageUrl}` : null,
      'END:VEVENT',
      'END:VCALENDAR',
    ].filter(Boolean);
    return lines.map(fold).join('\r\n') + '\r\n';
  }

  function download(filename, content) {
    const blob = new Blob([content], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  function safeFilename(s) {
    return s.replace(/[\\/:*?"<>|]/g, '_');
  }

  // ---- ボタンの追加 ----
  function addButtons(root) {
    const links = root.querySelectorAll(`a[href*="type=g"]:not([${MARK}])`);
    links.forEach((g) => {
      g.setAttribute(MARK, 'done');
      const btn = document.createElement('a');
      btn.href = '#';
      btn.textContent = 'iCal';
      btn.title = 'この経路を .ics ファイルでダウンロード（Appleカレンダー等に登録）';
      btn.className = g.className;
      btn.setAttribute(MARK, 'button');
      btn.style.marginLeft = '0.5em';

      btn.addEventListener('click', async (e) => {
        e.preventDefault();
        const label = btn.textContent;
        btn.textContent = '作成中…';
        try {
          const ev = await fetchEvent(g.href);
          const ics = buildIcs(ev, location.href);
          download(safeFilename(`${ev.title}_${ev.start.slice(0, 8)}_${ev.start.slice(9, 13)}.ics`), ics);
        } catch (err) {
          console.error('[jorudan2ics]', err);
          alert(`jorudan2ics: .ics を作れませんでした\n${err.message}`);
        } finally {
          btn.textContent = label;
        }
      });

      // 元のボタンが <li> の中なら、同じ形の <li> を隣に作る
      const li = g.closest('li');
      if (li && li.parentNode) {
        const newLi = document.createElement('li');
        newLi.className = li.className;
        newLi.appendChild(btn);
        li.after(newLi);
      } else {
        g.after(btn);
      }
    });
  }

  addButtons(document);
  new MutationObserver(() => addButtons(document))
    .observe(document.body, { childList: true, subtree: true });
})();
