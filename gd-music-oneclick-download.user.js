// ==UserScript==
// @name         GD音乐台 · 一键下载正在播放列表（新版后台 Blob 下载）
// @version      1.0.0
// @description  在 GD 音乐台顶部按钮栏添加「一键下载」按钮：按顺序逐首下载「正在播放」列表中的全部歌曲，自动使用新版后台 Blob 下载（自动命名并内嵌标签、封面、歌词），带进度面板、失败重试与中止。
// @author       StarSpace
// @namespace    https://github.com/usxs/gd-music-oneclick-download
// @homepageURL  https://github.com/usxs/gd-music-oneclick-download
// @supportURL   https://github.com/usxs/gd-music-oneclick-download/issues
// @updateURL    https://raw.githubusercontent.com/usxs/gd-music-oneclick-download/main/gd-music-oneclick-download.user.js
// @downloadURL  https://raw.githubusercontent.com/usxs/gd-music-oneclick-download/main/gd-music-oneclick-download.user.js
// @match        https://music.gdstudio.xyz/*
// @match        https://music.gdstudio.org/*
// @run-at       document-idle
// @noframes
// @grant        none
// @license      MIT
// ==/UserScript==

(function () {
    'use strict';

    var VERSION = '1.0.0';

    // 核心逻辑会被序列化后注入页面上下文执行，
    // 这样无论油猴管理器是否有沙箱，都能直接访问站点的全局变量与函数（rem / musicList / ajaxUrl 等）。
    // 注意：此函数内部不能引用外部的任何变量。
    function gdOneClickDownloadMain(version) {
        'use strict';

        if (window.__gdbdMainLoaded) return;
        window.__gdbdMainLoaded = true;

        var CONFIG = {
            GAP_MS: 3000,                // 歌曲之间的间隔
            RETRY_WAIT_MS: 3000,         // 失败后重试前等待
            MAX_RETRIES: 2,              // 失败后最多重试次数（不含首次）
            URL_TIMEOUT_MS: 25000,       // 获取下载地址超时
            PIC_API_TIMEOUT_MS: 15000,   // 重新获取封面地址超时
            PIC_IDLE_MS: 20000,          // 下载封面无数据超时
            LYRIC_TIMEOUT_MS: 15000,     // 获取歌词超时（超时则不内嵌歌词，不视为失败）
            AUDIO_IDLE_MS: 90000,        // 下载音频时连续无数据的超时
            TAG_TIMEOUT_MS: 120000,      // 写入元数据超时
            SITE_IDLE_WAIT_MS: 20000,    // 等待站点自身下载结束的最长时间
            ALLOWED_EXT: 'mp3 flac ogg m4a m4s mp4 aac wav alac aiff aif ape'.split(' ')
        };

        var state = {
            running: false,
            stopRequested: false,
            total: 0,
            finished: 0,
            ok: 0,
            fail: 0,
            skipped: 0,
            stageFrac: 0,
            activeAbort: null
        };

        var ui = {
            panel: null,
            els: {}
        };

        /* ---------------- 通用工具 ---------------- */

        function abortError() {
            var e = new Error('已中止');
            e.gdbdAborted = true;
            return e;
        }

        function isAbort(err) {
            return !!(err && err.gdbdAborted);
        }

        function errText(err) {
            if (!err) return '未知错误';
            return String(err.message || err);
        }

        function deepClone(obj) {
            try { return JSON.parse(JSON.stringify(obj)); } catch (e) { return obj; }
        }

        function fmtBytes(n) {
            if (n === undefined || n === null || isNaN(n)) return '';
            if (n < 1024) return n + ' B';
            if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
            if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
            return (n / 1073741824).toFixed(2) + ' GB';
        }

        function displayName(item) {
            var n = (item && item.name) || '未知歌曲';
            return (item && item.artist) ? item.artist + ' - ' + n : n;
        }

        function withProxy(url) {
            if (!url) return '';
            var proxy = window.mkPlayer && window.mkPlayer.proxyUrl;
            if (proxy !== undefined && proxy !== null && proxy !== '' && String(url).indexOf(proxy) === -1) {
                return proxy + '/' + url;
            }
            return url;
        }

        // 与站点新版下载保持一致的命名规则
        function makeBaseName(item) {
            var name = item.name || 'untitled';
            var artist = item.artist || '';
            var format = window.mkPlayer ? window.mkPlayer.nameformat : 0;
            var base = 'untitled';
            if (format === 0) base = artist ? artist + ' - ' + name : name;
            else if (format === 1) base = artist ? name + ' - ' + artist : name;
            else if (format === 2) base = name;
            base = String(base).replace(/[\/:*?"<>|=]/g, ' ').trim();
            return base || 'untitled';
        }

        // 与站点新版下载保持一致的扩展名判定
        function extensionOf(item) {
            var parts = String(item.url || '').split('?')[0].split('.');
            var ext = String(parts[parts.length - 1] || '').toLowerCase();
            if (CONFIG.ALLOWED_EXT.indexOf(ext) === -1) ext = item.br > 320 ? 'flac' : 'mp3';
            return ext;
        }

        function skipReasonFor(item) {
            if (!item || typeof item !== 'object') return '无效条目';
            if (item.source === 'embeat') return 'Embeat 源仅支持在线播放';
            if (!item.id) return '缺少歌曲 ID';
            return '';
        }

        function snapshotPlaying() {
            var list = null;
            try {
                if (window.musicList && window.musicList[1] && Array.isArray(window.musicList[1].item)) {
                    list = window.musicList[1].item;
                }
            } catch (e) {}
            if ((!list || !list.length) && typeof window.playerReaddata === 'function') {
                try {
                    var saved = window.playerReaddata('playing');
                    if (Array.isArray(saved)) list = saved;
                } catch (e2) {}
            }
            if (!list || !list.length) return [];
            return list.filter(function (x) { return x && typeof x === 'object'; }).map(deepClone);
        }

        /* ---------------- 可中止的异步操作 ---------------- */

        function sleep(ms) {
            return new Promise(function (resolve, reject) {
                if (state.stopRequested) return reject(abortError());
                var done = false;
                function finish(err) {
                    if (done) return;
                    done = true;
                    clearTimeout(timer);
                    if (state.activeAbort === abort) state.activeAbort = null;
                    if (err) reject(err); else resolve();
                }
                function abort() { finish(abortError()); }
                var timer = setTimeout(function () { finish(); }, ms);
                state.activeAbort = abort;
            });
        }

        // GET 请求：responseType 为 arraybuffer / text 等；带“无数据超时”，可在中止时立即中断
        function xhrGet(url, responseType, opts) {
            opts = opts || {};
            return new Promise(function (resolve, reject) {
                if (state.stopRequested) return reject(abortError());
                var xhr = new XMLHttpRequest();
                var done = false;
                var idleTimer = null;

                function cleanup() {
                    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
                    if (state.activeAbort === abort) state.activeAbort = null;
                    xhr.onload = null;
                    xhr.onerror = null;
                    xhr.onabort = null;
                    xhr.ontimeout = null;
                    xhr.onprogress = null;
                }
                function finish(err, value) {
                    if (done) return;
                    done = true;
                    cleanup();
                    if (err) reject(err); else resolve(value);
                }
                function stopXhr() {
                    try { xhr.abort(); } catch (e) {}
                }
                function abort() {
                    finish(abortError());
                    stopXhr();
                }
                function kickIdle() {
                    if (!opts.idleMs) return;
                    if (idleTimer) clearTimeout(idleTimer);
                    idleTimer = setTimeout(function () {
                        finish(new Error('下载超时（长时间无数据）'));
                        stopXhr();
                    }, opts.idleMs);
                }

                xhr.open('GET', url, true);
                xhr.responseType = responseType || '';
                xhr.withCredentials = false;
                xhr.onprogress = function (ev) {
                    kickIdle();
                    if (typeof opts.onProgress === 'function') {
                        try {
                            opts.onProgress(
                                ev && ev.loaded ? ev.loaded : 0,
                                ev && ev.lengthComputable ? ev.total : 0
                            );
                        } catch (e) {}
                    }
                };
                xhr.onload = function () {
                    if (xhr.status >= 200 && xhr.status < 300) finish(null, xhr.response);
                    else finish(new Error('HTTP ' + xhr.status));
                };
                xhr.onerror = function () { finish(new Error('网络请求失败')); };
                xhr.onabort = function () { finish(state.stopRequested ? abortError() : new Error('请求被中止')); };
                xhr.ontimeout = function () { finish(new Error('请求超时')); };

                state.activeAbort = abort;
                kickIdle();
                try { xhr.send(); } catch (e) { finish(new Error('请求发送失败：' + errText(e))); }
            });
        }

        // 通过站点 ajaxUrl 获取真实下载地址（带超时；站点原函数出错时不会回调）
        function fetchUrl(item) {
            return new Promise(function (resolve, reject) {
                if (state.stopRequested) return reject(abortError());
                var settled = false;
                var jq = null;
                var prevAjaxError = window.ajaxError;
                var hooked = false;
                // 站点 ajaxUrl 请求失败时只会调用全局 ajaxError 而不回调，这里临时挂钩以便立即失败重试
                function onAjaxError(status) {
                    if (!settled) finish(new Error('获取下载地址失败（' + (status ? 'HTTP ' + status : '网络错误') + '）'));
                    if (typeof prevAjaxError === 'function') {
                        try { prevAjaxError.apply(this, arguments); } catch (e) {}
                    }
                }
                function restoreAjaxError() {
                    if (hooked && window.ajaxError === onAjaxError) window.ajaxError = prevAjaxError;
                    hooked = false;
                }
                function clearJq() {
                    if (jq && typeof jq.abort === 'function') {
                        try { jq.abort(); } catch (e) {}
                    }
                }
                function finish(err, value) {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    restoreAjaxError();
                    if (state.activeAbort === abort) state.activeAbort = null;
                    if (err) reject(err); else resolve(value);
                }
                function abort() {
                    finish(abortError());
                    clearJq();
                }
                var timer = setTimeout(function () {
                    finish(new Error('获取下载地址超时'));
                    clearJq();
                }, CONFIG.URL_TIMEOUT_MS);
                state.activeAbort = abort;
                try {
                    try {
                        window.ajaxError = onAjaxError;
                        hooked = window.ajaxError === onAjaxError;
                    } catch (e) {}
                    window.ajaxUrl(item, function (it) { finish(null, it); });
                    jq = window.currentAjax;
                } catch (e) {
                    finish(new Error('获取下载地址失败：' + errText(e)));
                }
            });
        }

        // 解析封面地址（最多请求一次封面 API，失败则回退到列表里已有的封面地址）
        function resolveCoverUrl(item) {
            var pic = item.pic || '';
            if (pic.indexOf('300y300') !== -1) {
                return Promise.resolve(pic.replace('300y300', '640y640'));
            }
            if (pic && !(item.pic_size < 500)) return Promise.resolve(pic);
            if (!item.pic_id) return Promise.resolve(pic);

            var probe = deepClone(item);
            probe.pic_size = item.source === 'tencent' ? 500 : 640;
            return new Promise(function (resolve) {
                var settled = false;
                function done(it) {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    if (state.activeAbort === abort) state.activeAbort = null;
                    resolve((it && it.pic) || pic);
                }
                function abort() { done(null); }
                var timer = setTimeout(function () { done(null); }, CONFIG.PIC_API_TIMEOUT_MS);
                state.activeAbort = abort;
                try {
                    window.ajaxPic(probe, function (it) { done(it); });
                } catch (e) { done(null); }
            });
        }

        function fetchCoverBytes(item) {
            return resolveCoverUrl(item).then(function (picUrl) {
                if (state.stopRequested) throw abortError();
                if (!picUrl) return null;
                return xhrGet(withProxy(picUrl), 'arraybuffer', { idleMs: CONFIG.PIC_IDLE_MS }).then(function (buf) {
                    if (!buf || !buf.byteLength) return null;
                    return new Uint8Array(buf);
                }).catch(function (err) {
                    if (isAbort(err)) throw err;
                    return null; // 封面失败不影响歌曲下载
                });
            });
        }

        // 通过站点 ajaxLyricBlob 获取歌词（失败或超时仅返回空字符串）
        function fetchLyrics(item) {
            return new Promise(function (resolve) {
                if (state.stopRequested) return resolve('');
                if (!item.lyric_id || typeof window.ajaxLyricBlob !== 'function') return resolve('');
                var settled = false;
                function done(text) {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    if (state.activeAbort === abort) state.activeAbort = null;
                    resolve(typeof text === 'string' ? text : '');
                }
                function abort() { done(''); }
                var timer = setTimeout(function () { done(''); }, CONFIG.LYRIC_TIMEOUT_MS);
                state.activeAbort = abort;
                try {
                    window.ajaxLyricBlob(item, null, function (a, b, text) { done(text); });
                } catch (e) { done(''); }
            });
        }

        function fetchAudio(item) {
            return xhrGet(withProxy(item.url), 'arraybuffer', {
                idleMs: CONFIG.AUDIO_IDLE_MS,
                onProgress: function (loaded, total) {
                    if (total > 0) {
                        var p = Math.max(0, Math.min(1, loaded / total));
                        setStage('下载音频 ' + Math.floor(p * 100) + '%（' + fmtBytes(loaded) + ' / ' + fmtBytes(total) + '）', 0.15 + p * 0.72);
                    } else {
                        setStage('下载音频（已接收 ' + fmtBytes(loaded) + '）', 0.4);
                    }
                }
            });
        }

        // 写入标签/封面/歌词。MusicTag.write 成功时回调 Blob，失败时回调 Error。
        function writeTag(audioBuffer, item, cover, lyrics) {
            return new Promise(function (resolve) {
                var settled = false;
                var timer = setTimeout(function () {
                    finish(false, null, new Error('写入元数据超时'));
                }, CONFIG.TAG_TIMEOUT_MS);

                function finish(ok, blob, err) {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    resolve({ ok: ok, blob: blob, error: err || null });
                }

                if (!window.MusicTag || typeof window.MusicTag.write !== 'function') {
                    return finish(false, null, new Error('MusicTag 不可用'));
                }
                try {
                    var blob = new Blob([audioBuffer]);
                    window.MusicTag.write(blob, {
                        title: item.name ? item.name : '',
                        artist: item.artist ? item.artist : '',
                        album: item.album ? item.album : '',
                        lyrics: lyrics ? lyrics : '',
                        cover: cover ? cover : new Uint8Array(0)
                    }, function (result) {
                        if (result && Object.prototype.toString.call(result) === '[object Blob]') {
                            finish(true, result);
                        } else {
                            finish(false, null, result instanceof Error ? result : new Error('写入元数据失败'));
                        }
                    });
                } catch (e) {
                    finish(false, null, e);
                }
            });
        }

        function saveBlob(blob, filename) {
            var saved = false;
            if (typeof window.saveAs === 'function') {
                try {
                    window.saveAs(blob, filename);
                    saved = true;
                } catch (e) {}
            }
            if (!saved && typeof window.openDownloadDialog === 'function' && window.URL && URL.createObjectURL) {
                var url = URL.createObjectURL(blob);
                try {
                    window.openDownloadDialog(url, filename);
                    saved = true;
                } finally {
                    setTimeout(function () { try { URL.revokeObjectURL(url); } catch (e) {} }, 40000);
                }
            }
            if (!saved) throw new Error('浏览器缺少可用的文件保存接口');
        }

        /* ---------------- 单首歌曲的新版后台 Blob 下载 ---------------- */

        async function downloadOne(item) {
            setStage('获取下载地址…', 0.02);
            await fetchUrl(item);
            if (state.stopRequested) throw abortError();
            if (!item.url) throw new Error('未获取到下载地址（可能受版权或音源限制）');

            var filename = makeBaseName(item) + '.' + extensionOf(item);
            setCurrent('当前：' + displayName(item));

            setStage('获取封面…', 0.08);
            var cover = await fetchCoverBytes(item);
            if (state.stopRequested) throw abortError();

            setStage('获取歌词…', 0.14);
            var lyrics = await fetchLyrics(item);
            if (state.stopRequested) throw abortError();

            setStage('下载音频 0%', 0.15);
            var audioBuf = await fetchAudio(item);
            if (state.stopRequested) throw abortError();
            if (!audioBuf || !audioBuf.byteLength) throw new Error('音频数据为空');

            setStage('写入标签 / 封面 / 歌词…', 0.9);
            var tagged = await writeTag(audioBuf, item, cover, lyrics);

            var blob;
            var note = '';
            if (tagged.ok) {
                blob = tagged.blob;
            } else {
                // 站点使用的 MusicTag 只支持 MP3 / FLAC；其他格式或写入失败时，直接保存原始音频
                blob = new Blob([audioBuf]);
                note = '无法写入内嵌元数据（' + errText(tagged.error) + '），已保存原始音频';
            }

            setStage('保存 ' + filename, 0.98);
            try {
                saveBlob(blob, filename);
            } catch (e) {
                throw new Error('保存文件失败：' + errText(e));
            }
            return { filename: filename, note: note };
        }

        function waitForSiteIdle() {
            return new Promise(function (resolve) {
                var start = Date.now();
                (function check() {
                    if (state.stopRequested) return resolve();
                    if (!window.isDownloading) return resolve();
                    if (Date.now() - start >= CONFIG.SITE_IDLE_WAIT_MS) return resolve();
                    setTimeout(check, 250);
                })();
            });
        }

        /* ---------------- 界面 ---------------- */

        var CSS_TEXT = [
            '#gdbd-panel{position:fixed;right:16px;bottom:16px;width:344px;max-width:calc(100vw - 24px);z-index:99999;box-sizing:border-box;background:rgba(22,24,23,.97);color:#eef2f0;border:1px solid rgba(255,255,255,.14);border-radius:12px;box-shadow:0 14px 40px rgba(0,0,0,.5);font-family:Tahoma,Arial,"PingFang SC","Microsoft YaHei",sans-serif;font-size:13px;line-height:1.5;overflow:hidden;text-align:left;}',
            '#gdbd-panel *{box-sizing:border-box;}',
            '#gdbd-panel.gdbd-hidden{display:none!important;}',
            '#gdbd-panel .gdbd-head{display:flex;align-items:center;justify-content:space-between;padding:10px 14px;background:rgba(255,255,255,.05);border-bottom:1px solid rgba(255,255,255,.08);cursor:move;user-select:none;-webkit-user-select:none;touch-action:none;}',
            '#gdbd-panel .gdbd-title{font-weight:700;font-size:13px;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
            '#gdbd-panel .gdbd-title:before{content:"";display:inline-block;width:8px;height:8px;border-radius:50%;background:#31c27c;margin-right:8px;vertical-align:1px;}',
            '#gdbd-panel .gdbd-body{padding:12px 14px 10px;}',
            '#gdbd-panel .gdbd-summary{display:flex;align-items:center;justify-content:space-between;font-size:12px;color:#aeb8b3;margin-bottom:7px;}',
            '#gdbd-panel .gdbd-count{color:#fff;font-weight:700;}',
            '#gdbd-panel .gdbd-bar{height:5px;border-radius:3px;background:rgba(255,255,255,.12);overflow:hidden;margin-bottom:10px;}',
            '#gdbd-panel .gdbd-bar i{display:block;height:100%;width:0;border-radius:3px;background:linear-gradient(90deg,#2bb673,#5fe0a6);transition:width .2s linear;}',
            '#gdbd-panel .gdbd-current{font-size:13px;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-height:20px;}',
            '#gdbd-panel .gdbd-stage{font-size:12px;color:#9fb0a8;min-height:18px;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
            '#gdbd-panel .gdbd-log{list-style:none;margin:8px 0 0;padding:6px 0 0;max-height:104px;overflow-y:auto;border-top:1px dashed rgba(255,255,255,.12);}',
            '#gdbd-panel .gdbd-log.gdbd-log-empty{display:none;}',
            '#gdbd-panel .gdbd-log li{display:flex;gap:6px;font-size:12px;line-height:1.45;padding:2px 0;word-break:break-all;}',
            '#gdbd-panel .gdbd-log .gdbd-mark{flex:0 0 auto;font-weight:700;}',
            '#gdbd-panel .gdbd-log li.gdbd-fail{color:#ff8a80;}',
            '#gdbd-panel .gdbd-log li.gdbd-skip{color:#a9b3ae;}',
            '#gdbd-panel .gdbd-log li.gdbd-warn{color:#ffd180;}',
            '#gdbd-panel .gdbd-hint{margin-top:8px;font-size:11px;color:#85948d;line-height:1.5;}',
            '#gdbd-panel .gdbd-actions{display:flex;justify-content:flex-end;gap:8px;padding:0 14px 12px;}',
            '#gdbd-panel .gdbd-btn{appearance:none;-webkit-appearance:none;display:inline-block;width:auto;height:auto;margin:0;padding:6px 16px;border-radius:6px;border:1px solid rgba(255,255,255,.22);background:transparent;color:#e8eeeb;font-family:inherit;font-size:12px;line-height:1.4;cursor:pointer;opacity:1;filter:none;text-shadow:none;box-shadow:none;transition:background .15s,border-color .15s,color .15s;}',
            '#gdbd-panel .gdbd-btn:hover{background:rgba(255,255,255,.1);border-color:rgba(255,255,255,.4);color:#fff;}',
            '#gdbd-panel .gdbd-btn:focus{outline:none;}',
            '#gdbd-panel .gdbd-btn.gdbd-btn-primary{border-color:#31c27c;color:#31c27c;}',
            '#gdbd-panel .gdbd-btn.gdbd-btn-primary:hover{background:rgba(49,194,124,.18);color:#7fe6b6;}',
            '#gdbd-panel [hidden]{display:none!important;}',
            '#gdbd-toast{position:fixed;left:50%;top:72px;transform:translateX(-50%);z-index:100000;max-width:calc(100vw - 32px);padding:8px 16px;border-radius:8px;background:rgba(22,24,23,.95);color:#fff;border:1px solid rgba(255,255,255,.14);box-shadow:0 8px 24px rgba(0,0,0,.35);font-size:13px;line-height:1.5;opacity:0;pointer-events:none;transition:opacity .2s;text-align:center;}',
            '#gdbd-toast.gdbd-show{opacity:1;}',
            '#btn-area .gdbd-top-btn{border-color:#31c27c;color:#31c27c;opacity:1;}',
            '#btn-area .gdbd-top-btn:hover{background:rgba(49,194,124,.16);border-color:#31c27c;color:#7fe6b6;}',
            '@media screen and (max-width:1100px) and (min-width:901px){#btn-area .btn{padding-left:14px;padding-right:14px;}}',
            '@media screen and (max-width:900px){#btn-area .btn{width:20%;}#btn-area .gdbd-top-btn{border:none;line-height:35px;}}'
        ].join('\n');

        function ensureStyles() {
            if (document.getElementById('gdbd-style')) return;
            var style = document.createElement('style');
            style.id = 'gdbd-style';
            style.textContent = CSS_TEXT;
            (document.head || document.documentElement).appendChild(style);
        }

        function toast(msg) {
            var t = document.getElementById('gdbd-toast');
            if (!t) {
                ensureStyles();
                t = document.createElement('div');
                t.id = 'gdbd-toast';
                document.body.appendChild(t);
            }
            t.textContent = msg;
            t.className = 'gdbd-show';
            if (toast._timer) clearTimeout(toast._timer);
            toast._timer = setTimeout(function () { t.className = ''; }, 2800);
        }

        function enableDrag(panel, head) {
            var drag = null;
            head.addEventListener('pointerdown', function (e) {
                if (e.button !== undefined && e.button !== 0) return;
                var r = panel.getBoundingClientRect();
                drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
                panel.style.left = r.left + 'px';
                panel.style.top = r.top + 'px';
                panel.style.right = 'auto';
                panel.style.bottom = 'auto';
                try { head.setPointerCapture(e.pointerId); } catch (err) {}
                e.preventDefault();
            });
            head.addEventListener('pointermove', function (e) {
                if (!drag) return;
                var w = panel.offsetWidth || 340;
                var maxX = Math.max(0, window.innerWidth - 80);
                var maxY = Math.max(0, window.innerHeight - 44);
                var x = Math.min(Math.max(-(w - 80), e.clientX - drag.dx), maxX);
                var y = Math.min(Math.max(0, e.clientY - drag.dy), maxY);
                panel.style.left = x + 'px';
                panel.style.top = y + 'px';
            });
            function end() { drag = null; }
            head.addEventListener('pointerup', end);
            head.addEventListener('pointercancel', end);
        }

        function ensurePanel() {
            if (ui.panel && document.body.contains(ui.panel)) return ui.panel;
            ensureStyles();

            var panel = document.createElement('div');
            panel.id = 'gdbd-panel';
            panel.className = 'gdbd-hidden';
            panel.setAttribute('role', 'dialog');
            panel.setAttribute('aria-label', '一键下载进度');

            var head = document.createElement('div');
            head.className = 'gdbd-head';
            var title = document.createElement('div');
            title.className = 'gdbd-title';
            title.textContent = '一键下载 · 正在播放';
            head.appendChild(title);

            var body = document.createElement('div');
            body.className = 'gdbd-body';

            var summary = document.createElement('div');
            summary.className = 'gdbd-summary';
            var count = document.createElement('span');
            count.className = 'gdbd-count';
            count.textContent = '已完成 0 / 0';
            var stateEl = document.createElement('span');
            stateEl.className = 'gdbd-state';
            summary.appendChild(count);
            summary.appendChild(stateEl);

            var bar = document.createElement('div');
            bar.className = 'gdbd-bar';
            var barFill = document.createElement('i');
            bar.appendChild(barFill);

            var current = document.createElement('div');
            current.className = 'gdbd-current';
            var stage = document.createElement('div');
            stage.className = 'gdbd-stage';

            var log = document.createElement('ul');
            log.className = 'gdbd-log gdbd-log-empty';

            var hint = document.createElement('div');
            hint.className = 'gdbd-hint';
            hint.textContent = '提示：若浏览器提示“允许下载多个文件”，请点击允许；下载期间请勿关闭页面。';

            body.appendChild(summary);
            body.appendChild(bar);
            body.appendChild(current);
            body.appendChild(stage);
            body.appendChild(log);
            body.appendChild(hint);

            var actions = document.createElement('div');
            actions.className = 'gdbd-actions';
            var abortBtn = document.createElement('button');
            abortBtn.type = 'button';
            abortBtn.className = 'gdbd-btn gdbd-btn-primary gdbd-abort';
            abortBtn.textContent = '中止下载';
            var closeBtn = document.createElement('button');
            closeBtn.type = 'button';
            closeBtn.className = 'gdbd-btn gdbd-close';
            closeBtn.textContent = '关闭';
            closeBtn.hidden = true;
            actions.appendChild(abortBtn);
            actions.appendChild(closeBtn);

            panel.appendChild(head);
            panel.appendChild(body);
            panel.appendChild(actions);
            document.body.appendChild(panel);

            abortBtn.addEventListener('click', requestAbort);
            closeBtn.addEventListener('click', function () {
                panel.className = 'gdbd-hidden';
            });
            enableDrag(panel, head);

            ui.panel = panel;
            ui.els = {
                title: title,
                count: count,
                state: stateEl,
                bar: barFill,
                current: current,
                stage: stage,
                log: log,
                abortBtn: abortBtn,
                closeBtn: closeBtn
            };
            return panel;
        }

        function overallFraction() {
            if (!state.total) return 0;
            var done = state.finished + (state.running ? Math.max(0, Math.min(1, state.stageFrac)) : 0);
            return Math.max(0, Math.min(1, done / state.total));
        }

        function renderBar() {
            if (!ui.els.bar) return;
            ui.els.bar.style.width = (Math.round(overallFraction() * 1000) / 10) + '%';
        }

        function renderProgress() {
            if (!ui.els.count) return;
            ui.els.count.textContent = '已完成 ' + state.finished + ' / ' + state.total;
            renderBar();
        }

        function setCurrent(text) {
            if (ui.els.current) ui.els.current.textContent = text;
        }

        function setStage(text, frac) {
            if (typeof frac === 'number' && !isNaN(frac)) state.stageFrac = frac;
            if (ui.els.stage) ui.els.stage.textContent = text || '';
            renderBar();
        }

        function addLog(type, label, msg) {
            if (!ui.els.log) return;
            var li = document.createElement('li');
            li.className = 'gdbd-' + type;
            var mark = document.createElement('span');
            mark.className = 'gdbd-mark';
            mark.textContent = type === 'fail' ? '✗' : (type === 'skip' ? '⊘' : '!');
            var text = document.createElement('span');
            text.className = 'gdbd-text';
            text.textContent = label + '：' + msg;
            li.appendChild(mark);
            li.appendChild(text);
            ui.els.log.appendChild(li);
            ui.els.log.className = 'gdbd-log';
            ui.els.log.scrollTop = ui.els.log.scrollHeight;
        }

        function resetUiForRun(total) {
            ensurePanel();
            var e = ui.els;
            e.title.textContent = '一键下载 · 正在播放';
            e.count.textContent = '已完成 0 / ' + total;
            e.state.textContent = '进行中';
            e.bar.style.width = '0%';
            e.current.textContent = '';
            e.stage.textContent = '准备中…';
            e.log.innerHTML = '';
            e.log.className = 'gdbd-log gdbd-log-empty';
            e.abortBtn.hidden = false;
            e.abortBtn.disabled = false;
            e.abortBtn.textContent = '中止下载';
            e.closeBtn.hidden = true;
            ui.panel.className = '';
        }

        function showPanel() {
            ensurePanel();
            ui.panel.className = '';
        }

        function requestAbort() {
            if (!state.running) return;
            state.stopRequested = true;
            if (ui.els.state) ui.els.state.textContent = '正在中止…';
            if (ui.els.stage) ui.els.stage.textContent = '正在中止当前操作…';
            var abort = state.activeAbort;
            state.activeAbort = null;
            if (abort) {
                try { abort(); } catch (e) {}
            }
        }

        /* ---------------- 批量下载主流程 ---------------- */

        async function runBatch() {
            if (state.running) {
                showPanel();
                toast('下载进行中，请查看进度面板');
                return;
            }
            var rawItems = snapshotPlaying();
            if (!rawItems.length) {
                toast('「正在播放」列表是空的，先添加几首歌吧');
                return;
            }

            // 强制使用新版下载，并让站点记住该偏好（单曲下载弹窗也会默认选中新版）
            try {
                window.rem.newdownload = 1;
                window.playerSavedata('newdownload', 1);
            } catch (e) {}

            state.running = true;
            state.stopRequested = false;
            state.total = rawItems.length;
            state.finished = 0;
            state.ok = 0;
            state.fail = 0;
            state.skipped = 0;
            state.stageFrac = 0;
            state.activeAbort = null;
            resetUiForRun(rawItems.length);

            try {
                for (var i = 0; i < rawItems.length; i++) {
                    if (state.stopRequested) break;
                    var raw = rawItems[i];
                    var label = displayName(raw);
                    setCurrent('当前：' + label);

                    var reason = skipReasonFor(raw);
                    if (reason) {
                        state.skipped++;
                        state.finished++;
                        addLog('skip', label, '已跳过（' + reason + '）');
                        state.stageFrac = 0;
                        setStage('已跳过（' + reason + '）', 0);
                        renderProgress();
                        if (i < rawItems.length - 1 && !state.stopRequested) {
                            setStage('等待 ' + (CONFIG.GAP_MS / 1000) + ' 秒后继续…', 0);
                            try { await sleep(CONFIG.GAP_MS); } catch (e) { break; }
                        }
                        continue;
                    }

                    var success = false;
                    var lastErr = null;
                    var attempts = 0;
                    var note = '';

                    for (var attempt = 0; attempt <= CONFIG.MAX_RETRIES; attempt++) {
                        if (state.stopRequested) break;
                        attempts = attempt + 1;
                        try {
                            await waitForSiteIdle();
                            if (state.stopRequested) break;
                            var item = deepClone(raw);
                            window.isDownloading = true;
                            var res;
                            try {
                                res = await downloadOne(item);
                            } finally {
                                window.isDownloading = false;
                            }
                            success = true;
                            note = (res && res.note) || '';
                            break;
                        } catch (err) {
                            window.isDownloading = false;
                            if (isAbort(err) || state.stopRequested) {
                                lastErr = err;
                                break;
                            }
                            lastErr = err;
                            if (attempt < CONFIG.MAX_RETRIES) {
                                setStage('第 ' + (attempt + 1) + ' 次失败：' + errText(err) + '，' + (CONFIG.RETRY_WAIT_MS / 1000) + ' 秒后重试（最多重试 ' + CONFIG.MAX_RETRIES + ' 次）…', 0);
                                try { await sleep(CONFIG.RETRY_WAIT_MS); } catch (e) { break; }
                            }
                        }
                    }
                    window.isDownloading = false;

                    if (success) {
                        state.ok++;
                        state.finished++;
                        if (note) addLog('warn', label, note);
                        state.stageFrac = 0;
                        setStage('已保存', 0);
                        renderProgress();
                        if (state.stopRequested) break;
                    } else if (state.stopRequested) {
                        break;
                    } else {
                        state.fail++;
                        state.finished++;
                        addLog('fail', label, errText(lastErr) + (attempts > 1 ? '（共尝试 ' + attempts + ' 次）' : ''));
                        state.stageFrac = 0;
                        setStage('下载失败：' + errText(lastErr), 0);
                        renderProgress();
                    }

                    if (i < rawItems.length - 1 && !state.stopRequested) {
                        setStage('等待 ' + (CONFIG.GAP_MS / 1000) + ' 秒后继续…', 0);
                        try { await sleep(CONFIG.GAP_MS); } catch (e) { break; }
                    }
                }
            } catch (fatal) {
                if (!isAbort(fatal)) addLog('fail', '批量任务', '意外错误：' + errText(fatal));
            } finally {
                window.isDownloading = false;
                var stopped = state.stopRequested;
                state.running = false;
                state.stageFrac = 0;
                state.activeAbort = null;
                var e = ui.els;
                e.abortBtn.hidden = true;
                e.closeBtn.hidden = false;
                e.title.textContent = stopped ? '一键下载 · 已中止' : '一键下载 · 已完成';
                e.state.textContent = stopped ? '已中止' : '已完成';
                e.current.textContent = '成功 ' + state.ok + ' 首 · 失败 ' + state.fail + ' 首 · 跳过 ' + state.skipped + ' 首';
                if (stopped) {
                    e.stage.textContent = '已中止，完成 ' + state.finished + ' / ' + state.total + ' 首';
                } else if (state.fail > 0) {
                    e.stage.textContent = '部分歌曲失败，详见上方记录；可再次点击「一键下载」重试。';
                } else {
                    e.stage.textContent = '全部处理完成。';
                }
                renderProgress();
            }
        }

        function onTopButtonClick() {
            if (state.running) {
                showPanel();
                toast('下载进行中，请查看进度面板');
                return;
            }
            try {
                window.rem.newdownload = 1;
                window.playerSavedata('newdownload', 1);
            } catch (e) {}
            runBatch();
        }

        /* ---------------- 初始化 ---------------- */

        function ensureButton() {
            if (document.getElementById('gdbd-top-btn')) return;
            var bar = document.getElementById('btn-area');
            if (!bar) return;
            var btn = document.createElement('span');
            btn.id = 'gdbd-top-btn';
            btn.className = 'btn gdbd-top-btn';
            btn.textContent = '一键下载';
            btn.title = '一键下载「正在播放」列表中的全部歌曲（新版后台 Blob 下载）';
            btn.setAttribute('role', 'button');
            btn.setAttribute('tabindex', '0');
            btn.addEventListener('click', function (e) {
                if (e && e.preventDefault) e.preventDefault();
                if (e && e.stopPropagation) e.stopPropagation();
                onTopButtonClick();
            });
            btn.addEventListener('keydown', function (e) {
                var key = e.key || '';
                if (key === 'Enter' || key === ' ' || e.keyCode === 13 || e.keyCode === 32) {
                    if (e.preventDefault) e.preventDefault();
                    onTopButtonClick();
                }
            });
            bar.appendChild(btn);
        }

        function siteReady() {
            return !!(
                window.rem &&
                window.musicList &&
                window.mkPlayer &&
                typeof window.ajaxUrl === 'function' &&
                typeof window.ajaxPic === 'function' &&
                typeof window.ajaxLyricBlob === 'function' &&
                typeof window.playerSavedata === 'function' &&
                document.getElementById('btn-area')
            );
        }

        function boot() {
            var tries = 0;
            (function attempt() {
                tries++;
                if (siteReady()) {
                    // 单曲下载弹窗保持原样，仅把默认偏好设为新版下载
                    try {
                        if (window.rem.newdownload !== 1) {
                            window.rem.newdownload = 1;
                            window.playerSavedata('newdownload', 1);
                        }
                    } catch (e) {}
                    ensureStyles();
                    ensurePanel();
                    ensureButton();
                    // 站点若重绘按钮栏，自动补回按钮
                    setInterval(function () { ensureButton(); }, 2000);
                    return;
                }
                if (tries < 200) setTimeout(attempt, 150);
            })();
        }

        try {
            console.info('[GD一键下载] 已加载 v' + version);
        } catch (e) {}
        boot();
    }

    // 防止重复注入
    if (document.getElementById('gdbd-page-flag')) return;
    var flag = document.createElement('meta');
    flag.id = 'gdbd-page-flag';
    flag.setAttribute('data-version', VERSION);
    (document.head || document.documentElement).appendChild(flag);

    try {
        var script = document.createElement('script');
        script.textContent = '(' + gdOneClickDownloadMain.toString() + ')(' + JSON.stringify(VERSION) + ');';
        (document.head || document.documentElement).appendChild(script);
        if (script.parentNode) script.parentNode.removeChild(script);
    } catch (e) {
        if (typeof console !== 'undefined' && console.error) console.error('[GD一键下载] 注入脚本失败：', e);
    }
})();
