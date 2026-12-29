// ==UserScript==
// @name         Achieve3000-AI-Auto-Accomplishment
// @namespace    http://tampermonkey.net/
// @version      27.1.03
// @description  Achieve3000-AI-Auto-Accomplishment v27.1.03 LTS：基于实机 DOM 快照精确适配 #infoDialogContainerMain / #infoDialogBtn 提交确认弹窗与 #feedbackActivityFormBtn (Next) 双步推进、过滤已提交隐藏态 TinyMCE、全流程巡检停滞看门狗递增与 Results Table 官方成绩表验真
// @author       Gemini; ColdDayNET
// @match        https://portal.achieve3000.net/*
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        unsafeWindow
// @connect      api.deepseek.com
// @connect      api.openai.com
// @connect      api.anthropic.com
// @connect      generativelanguage.googleapis.com
// @connect      openrouter.ai
// @connect      api.siliconflow.cn
// @connect      dashscope.aliyuncs.com
// @connect      ark.cn-beijing.volces.com
// @connect      open.bigmodel.cn
// @connect      api.moonshot.cn
// @connect      api.lingyiwanwu.com
// @connect      api.baichuan-ai.com
// @connect      api.minimax.chat
// @connect      api.stepfun.com
// @connect      api.groq.com
// @connect      api.together.xyz
// @connect      api.fireworks.ai
// @connect      api.mistral.ai
// @connect      api.perplexity.ai
// @connect      api.x.ai
// @connect      models.inference.ai.azure.com
// @connect      localhost
// @connect      127.0.0.1
// @connect      *
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    // =========================================================================
    // 0. 全局常量、配置校验、双次正确率统计、课前计划与看门狗存储 (LTS 27.1.xx)
    // =========================================================================

    const PROJECT_NAME = 'Achieve3000-AI-Auto-Accomplishment';
    const PROJECT_VERSION = '27.1.03';
    const PORTAL_HOME_URL = 'https://www.coldday.net';

    const DEFAULT_CONFIG = {
        apiBase: 'https://api.deepseek.com',
        apiKey: '',
        model: 'deepseek-flash',

        // 首次作答目标正确率范围 (%)
        accMinPct: 75,
        accMaxPct: 100,

        // 第二次作答目标正确率范围 (%)
        acc2MinPct: 88,
        acc2MaxPct: 100,

        // 蓝思值写作分级 + 可选高级自定义提示词覆盖
        lexileScore: 850,
        customWritingPrompt: '',

        // 三段独立拟人等待时间 (秒)
        readMinSec: 18,
        readMaxSec: 38,
        mcMinSec: 7,
        mcMaxSec: 18,
        essayMinSec: 16,
        essayMaxSec: 35,

        // 完成 WRITE 后的动作
        finishAction: 'my_lessons', // 'my_lessons' | 'home' | 'stay' | 'stretch'

        // 自动化子处理开关 (位于设置菜单中，仅在“自动运行”开启时生效)
        autoSubmit: true,
        autoTransitions: true,

        ratingAccessChoice: 'myself', // 'myself' | 'teacher' | 'close'
        ratingMinStars: 2,
        ratingMaxStars: 4,

        // 超时看门狗保底阈值 (每完成一篇文章自动重置)
        maxGuardRetries: 10,
        maxReloadRetries: 3
    };

    const DEFAULT_STATS = {
        lessonsCompleted: 0,
        lessonAccuracies: [],
        secondTryAccuracies: [],
        secondTryImperfectLessons: 0,
        completedLids: []
    };

    const DEFAULT_WATCHDOG = {
        lessonKey: '',
        activeStepKey: '',
        activeStepLabel: '',
        stepInitialAttemptDone: false,
        guardCount: 0,
        reloadCount: 0,
        pausedByWatchdog: false,
        updatedAt: 0
    };

    function loadConfig() {
        const saved = GM_getValue('a3k_ai_config', null);
        if (!saved) return { ...DEFAULT_CONFIG };
        try {
            const parsed = typeof saved === 'string' ? JSON.parse(saved) : saved;
            const merged = { ...DEFAULT_CONFIG, ...parsed };
            if (parsed.accMinPct === undefined && parsed.targetAccuracy !== undefined) {
                const legacyAcc = Math.min(100, Math.max(0, Number(parsed.targetAccuracy) || 100));
                merged.accMinPct = legacyAcc;
                merged.accMaxPct = legacyAcc;
            }
            if (parsed.acc2MinPct === undefined) {
                merged.acc2MinPct = Math.max(Number(merged.accMinPct) || 75, 88);
            }
            if (parsed.acc2MaxPct === undefined) {
                merged.acc2MaxPct = 100;
            }
            return merged;
        } catch (_) {
            return { ...DEFAULT_CONFIG };
        }
    }

    function saveConfig(cfg) {
        GM_setValue('a3k_ai_config', JSON.stringify(cfg));
    }

    /**
     * 严格校验设置菜单中的所有必填字段与数值范围
     */
    function validateConfigValues(raw) {
        const errors = [];

        const baseStr = String(raw.apiBase ?? '').trim();
        if (!baseStr) {
            errors.push('接口地址 (API Base URL) 不能为空。');
        } else {
            try {
                const u = new URL(baseStr);
                if (u.protocol !== 'http:' && u.protocol !== 'https:') {
                    errors.push('接口地址必须以 http:// 或 https:// 开头。');
                }
            } catch (_) {
                errors.push('接口地址格式不正确（示例：https://api.deepseek.com）。');
            }
        }

        const keyStr = String(raw.apiKey ?? '').trim();
        if (!keyStr) {
            errors.push('尚未填写 API 密钥 (API Key)。');
        }

        const modelStr = String(raw.model ?? '').trim();
        if (!modelStr) {
            errors.push('模型名称不能为空（示例：deepseek-flash）。');
        }

        const checkNum = (val, label, min, max, integerOnly = false) => {
            const s = String(val ?? '').trim();
            if (s === '') {
                errors.push(`「${label}」不能为空。`);
                return null;
            }
            const n = Number(s);
            if (!Number.isFinite(n)) {
                errors.push(`「${label}」必须是有效数字。`);
                return null;
            }
            if (integerOnly && !Number.isInteger(n)) {
                errors.push(`「${label}」必须是整数。`);
                return null;
            }
            if (n < min || n > max) {
                errors.push(`「${label}」必须在 ${min} 到 ${max} 之间（当前填写：${s}）。`);
                return null;
            }
            return n;
        };

        const acc1Min = checkNum(raw.accMinPct, '首次作答最低正确率 (%)', 0, 100);
        const acc1Max = checkNum(raw.accMaxPct, '首次作答最高正确率 (%)', 0, 100);
        if (acc1Min !== null && acc1Max !== null && acc1Min > acc1Max) {
            errors.push('首次作答最低正确率不能大于最高正确率。');
        }

        const acc2Min = checkNum(raw.acc2MinPct, '二次作答最低正确率 (%)', 0, 100);
        const acc2Max = checkNum(raw.acc2MaxPct, '二次作答最高正确率 (%)', 0, 100);
        if (acc2Min !== null && acc2Max !== null && acc2Min > acc2Max) {
            errors.push('二次作答最低正确率不能大于最高正确率。');
        }
        if (acc1Min !== null && acc2Max !== null && acc2Max < acc1Min) {
            errors.push('二次作答最高正确率不能低于首次作答最低正确率（首次已答对的题目不会变回错题）。');
        }

        const hasCustomPrompt = String(raw.customWritingPrompt ?? '').trim().length > 0;
        if (!hasCustomPrompt) {
            checkNum(raw.lexileScore, '用户蓝思值分数 (Lexile)', 100, 1700, true);
        } else if (String(raw.lexileScore ?? '').trim() !== '') {
            checkNum(raw.lexileScore, '用户蓝思值分数 (Lexile)', 100, 1700, true);
        }

        const rMin = checkNum(raw.readMinSec, '阅读文章最短等待 (秒)', 1, 600);
        const rMax = checkNum(raw.readMaxSec, '阅读文章最长等待 (秒)', 1, 600);
        if (rMin !== null && rMax !== null && rMin > rMax) {
            errors.push('阅读文章最短等待时间不能大于最长等待时间。');
        }

        const mMin = checkNum(raw.mcMinSec, '回答选择题最短等待 (秒)', 1, 600);
        const mMax = checkNum(raw.mcMaxSec, '回答选择题最长等待 (秒)', 1, 600);
        if (mMin !== null && mMax !== null && mMin > mMax) {
            errors.push('回答选择题最短等待时间不能大于最长等待时间。');
        }

        const eMin = checkNum(raw.essayMinSec, '简答/写作最短等待 (秒)', 1, 600);
        const eMax = checkNum(raw.essayMaxSec, '简答/写作最长等待 (秒)', 1, 600);
        if (eMin !== null && eMax !== null && eMin > eMax) {
            errors.push('简答/写作最短等待时间不能大于最长等待时间。');
        }

        checkNum(raw.maxGuardRetries, '守护超时触发刷新次数', 1, 50, true);
        checkNum(raw.maxReloadRetries, '强制刷新触发暂停次数', 1, 20, true);

        if (raw.ratingAccessChoice !== 'close') {
            const sMin = checkNum(raw.ratingMinStars, '随机评分最低星级', 1, 4, true);
            const sMax = checkNum(raw.ratingMaxStars, '随机评分最高星级', 1, 4, true);
            if (sMin !== null && sMax !== null && sMin > sMax) {
                errors.push('随机评分最低星级不能大于最高星级。');
            }
        }

        return {
            valid: errors.length === 0,
            errors
        };
    }

    function loadStats() {
        const savedV24 = GM_getValue('a3k_ai_stats_v24', null);
        if (savedV24) {
            try {
                const parsed = typeof savedV24 === 'string' ? JSON.parse(savedV24) : savedV24;
                const secondAccs = Array.isArray(parsed.secondTryAccuracies) ? parsed.secondTryAccuracies : [];
                const computedImperfect =
                    typeof parsed.secondTryImperfectLessons === 'number'
                        ? parsed.secondTryImperfectLessons
                        : secondAccs.filter((v) => Number(v) < 99.9).length;
                return {
                    lessonsCompleted: Number(parsed.lessonsCompleted) || 0,
                    lessonAccuracies: Array.isArray(parsed.lessonAccuracies) ? parsed.lessonAccuracies : [],
                    secondTryAccuracies: secondAccs,
                    secondTryImperfectLessons: computedImperfect,
                    completedLids: Array.isArray(parsed.completedLids) ? parsed.completedLids : []
                };
            } catch (_) {}
        }

        const savedV21 = GM_getValue('a3k_ai_stats_v21', null);
        if (savedV21) {
            try {
                const old = typeof savedV21 === 'string' ? JSON.parse(savedV21) : savedV21;
                return {
                    lessonsCompleted: Number(old.lessonsCompleted) || 0,
                    lessonAccuracies: Array.isArray(old.lessonAccuracies) ? old.lessonAccuracies : [],
                    secondTryAccuracies: [],
                    secondTryImperfectLessons: 0,
                    completedLids: Array.isArray(old.completedLids) ? old.completedLids : []
                };
            } catch (_) {}
        }

        return JSON.parse(JSON.stringify(DEFAULT_STATS));
    }

    function saveStats() {
        if (stats.completedLids.length > 400) {
            stats.completedLids = stats.completedLids.slice(-400);
        }
        if (stats.lessonAccuracies.length > 400) {
            stats.lessonAccuracies = stats.lessonAccuracies.slice(-400);
        }
        if (stats.secondTryAccuracies.length > 400) {
            stats.secondTryAccuracies = stats.secondTryAccuracies.slice(-400);
        }
        GM_setValue('a3k_ai_stats_v24', JSON.stringify(stats));
        renderStatsStrip();
    }

    function resetStats() {
        stats = JSON.parse(JSON.stringify(DEFAULT_STATS));
        saveStats();
    }

    function loadWatchdogState() {
        const raw = GM_getValue('a3k_watchdog_v23', null);
        if (!raw) return { ...DEFAULT_WATCHDOG };
        try {
            const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
            if (parsed.updatedAt && Date.now() - Number(parsed.updatedAt) > 30 * 60 * 1000 && !parsed.pausedByWatchdog) {
                return { ...DEFAULT_WATCHDOG };
            }
            return {
                lessonKey: String(parsed.lessonKey || ''),
                activeStepKey: String(parsed.activeStepKey || ''),
                activeStepLabel: String(parsed.activeStepLabel || ''),
                stepInitialAttemptDone: Boolean(parsed.stepInitialAttemptDone),
                guardCount: Math.max(0, parseInt(parsed.guardCount, 10) || 0),
                reloadCount: Math.max(0, parseInt(parsed.reloadCount, 10) || 0),
                pausedByWatchdog: Boolean(parsed.pausedByWatchdog),
                updatedAt: Number(parsed.updatedAt) || Date.now()
            };
        } catch (_) {
            return { ...DEFAULT_WATCHDOG };
        }
    }

    function saveWatchdogState() {
        watchdogState.updatedAt = Date.now();
        GM_setValue('a3k_watchdog_v23', JSON.stringify(watchdogState));
        renderWatchdogStrip();
    }

    function resetWatchdogCounters(clearPauseFlag = true, bindLessonKey = '') {
        const wasPaused = watchdogState.pausedByWatchdog;
        watchdogState.lessonKey = bindLessonKey || (isLessonPage() ? getCurrentLessonKey() : '');
        watchdogState.activeStepKey = '';
        watchdogState.activeStepLabel = '';
        watchdogState.stepInitialAttemptDone = false;
        watchdogState.guardCount = 0;
        watchdogState.reloadCount = 0;
        watchdogState.pausedByWatchdog = clearPauseFlag ? false : wasPaused;
        unknownRenderStreak = 0;
        saveWatchdogState();
        dismissOverlayModal('a3k-watchdog-alert-overlay');
    }

    function loadAllLessonPlans() {
        const raw = GM_getValue('a3k_lesson_plans_v24', null) || GM_getValue('a3k_lesson_plans_v21', null);
        if (!raw) return {};
        try {
            return typeof raw === 'string' ? JSON.parse(raw) : raw;
        } catch (_) {
            return {};
        }
    }

    function saveAllLessonPlans() {
        const keys = Object.keys(lessonPlansStore);
        if (keys.length > 25) {
            keys.slice(0, keys.length - 25).forEach((k) => delete lessonPlansStore[k]);
        }
        GM_setValue('a3k_lesson_plans_v24', JSON.stringify(lessonPlansStore));
        renderAccuracyRangeBanner();
    }

    function loadPersistedAutoState() {
        return Boolean(GM_getValue('a3k_auto_enabled', false));
    }

    let config = loadConfig();
    let stats = loadStats();
    let watchdogState = loadWatchdogState();
    let lessonPlansStore = loadAllLessonPlans();
    let autoEnabled = loadPersistedAutoState();

    let autoRunGeneration = 1;

    if (watchdogState.pausedByWatchdog && autoEnabled) {
        autoEnabled = false;
        GM_setValue('a3k_auto_enabled', false);
    }

    let isRunning = false;
    let isHandlingPopup = false;
    let lastSolvedSignature = '';
    let lastSolvedAt = 0;
    let stagnantRetryTick = 0;
    let lastPopupActionAt = 0;
    let lastTransitionSig = '';
    let lastTransitionAt = 0;
    let handledDoneLessonKey = '';
    let unknownRenderStreak = 0;
    let lastMyLessonsWdTickAt = 0;

    function clearSolvedSignatureState() {
        lastSolvedSignature = '';
        lastSolvedAt = 0;
        stagnantRetryTick = 0;
    }

    function markStepSolvedSignature(sig, backdateMs = 0) {
        lastSolvedSignature = sig || '';
        lastSolvedAt = sig ? Math.max(1, Date.now() - backdateMs) : 0;
        stagnantRetryTick = 0;
    }

    const sessionFinishedLids = new Set(
        JSON.parse(GM_getValue('a3k_recent_finished_lids', '[]') || '[]')
    );

    function markLidFinishedInSession(lid) {
        if (!lid) return;
        sessionFinishedLids.add(String(lid));
        const arr = Array.from(sessionFinishedLids).slice(-100);
        GM_setValue('a3k_recent_finished_lids', JSON.stringify(arr));
    }

    const lessonArticleCache = new Map();

    const timerState = {
        mode: watchdogState.pausedByWatchdog ? 'TIMEOUT' : 'IDLE',
        label: watchdogState.pausedByWatchdog
            ? '看门狗已暂停（连续刷新仍超时）'
            : '自动运行已关闭（所有自动处理已停用）',
        startTime: 0,
        endTime: 0,
        skipResolver: null
    };

    let nextScanAt = 0;
    const SCAN_INTERVAL_MS = 2200;

    function setPersistedAutoState(val) {
        const nextVal = Boolean(val);
        if (!nextVal && autoEnabled) {
            autoRunGeneration += 1;
            GM_setValue('a3k_pick_once_on_mylessons', false);
            if (typeof timerState.skipResolver === 'function') {
                timerState.skipResolver();
            }
        }
        autoEnabled = nextVal;
        GM_setValue('a3k_auto_enabled', autoEnabled);
        setAutoButtonVisual(autoEnabled);
    }

    function isLessonPage() {
        return location.pathname.toLowerCase().startsWith('/lesson/');
    }

    function isMyLessonsPage() {
        return location.pathname.toLowerCase().startsWith('/my_lessons');
    }

    function getCurrentLid() {
        const params = new URLSearchParams(location.search);
        return params.get('lid') || '';
    }

    function getCurrentLessonKey() {
        const lid = getCurrentLid();
        const isStretch = location.pathname.toLowerCase().includes('stretch') ? '_stretch' : '_main';
        return (lid || location.pathname) + isStretch;
    }

    function getReadingPane() {
        return (
            document.getElementById('reading pane') ||
            document.querySelector('[id="reading pane"]') ||
            document.querySelector('[aria-label="reading"]') ||
            document.getElementById('start-reading')?.parentElement ||
            document.getElementById('lessonTitle')?.parentElement ||
            null
        );
    }

    function sleep(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    // =========================================================================
    // APPLE 浅色风格模态提示框：配置完整性提醒 & 看门狗超时暂停告警
    // =========================================================================

    function dismissOverlayModal(id) {
        const existing = document.getElementById(id);
        if (existing) {
            existing.remove();
        }
    }

    function openConfigDrawer() {
        const pane = document.getElementById('a3k-ai-cfg-pane');
        const body = document.getElementById('a3k-ai-body');
        const minBtn = document.getElementById('a3k-ai-min-toggle');
        if (body && body.style.display === 'none') {
            body.style.display = 'block';
            if (minBtn) minBtn.textContent = '收起';
        }
        if (pane) {
            pane.style.display = 'block';
        }
    }

    function showConfigValidationPopup(errors, contextTitle = '设置未完成或填写有误') {
        dismissOverlayModal('a3k-config-alert-overlay');
        openConfigDrawer();

        const bulletText = errors.map((e, idx) => `${idx + 1}. ${e}`).join('\n');
        const nativeAlertMsg = `[v${PROJECT_VERSION}] ${contextTitle}\n\n请在设置中修正以下项目：\n${bulletText}`;

        const overlay = document.createElement('div');
        overlay.id = 'a3k-config-alert-overlay';
        overlay.style.cssText = [
            'position: fixed',
            'inset: 0',
            'z-index: 2147483647',
            'background: rgba(0, 0, 0, 0.28)',
            'backdrop-filter: blur(8px)',
            '-webkit-backdrop-filter: blur(8px)',
            'display: flex',
            'align-items: center',
            'justify-content: center',
            'font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Microsoft YaHei", sans-serif'
        ].join(';');

        const box = document.createElement('div');
        box.style.cssText = [
            'width: 440px',
            'max-width: 92vw',
            'background: #FFFFFF',
            'color: #1D1D1F',
            'border: 1px solid rgba(162, 170, 173, 0.45)',
            'border-radius: 18px',
            'box-shadow: 0 24px 60px rgba(0, 0, 0, 0.18), 0 4px 16px rgba(0, 0, 0, 0.06)',
            'padding: 22px 24px',
            'line-height: 1.6',
            'font-size: 13.5px'
        ].join(';');

        box.innerHTML = `
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;padding-bottom:10px;border-bottom:1px solid rgba(162,170,173,0.3);">
                <strong id="a3k-cfg-modal-title" style="color:#000000;font-size:15.5px;font-weight:600;"></strong>
                <span style="font-size:11px;background:#FFF4E5;color:#B25000;border:1px solid #FFD599;padding:2px 8px;border-radius:999px;font-weight:600;">配置检查</span>
            </div>
            <div style="color:#515154;margin-bottom:10px;">
                检测到以下配置项尚未填写完整或数值超出合理范围，请修正后再继续运行：
            </div>
            <ul id="a3k-cfg-modal-list" style="margin:0 0 18px 0;padding:10px 14px 10px 28px;background:#F5F5F7;border:1px solid rgba(162,170,173,0.35);border-radius:12px;color:#B25000;font-size:12.5px;max-height:200px;overflow-y:auto;"></ul>
            <div style="display:flex;justify-content:flex-end;">
                <button id="a3k-cfg-modal-ok" type="button" style="padding:8px 20px;background:#0071E3;color:#FFFFFF;border:none;border-radius:980px;cursor:pointer;font-weight:600;font-size:13px;">前往修改设置</button>
            </div>
        `;

        overlay.appendChild(box);
        document.body.appendChild(overlay);

        box.querySelector('#a3k-cfg-modal-title').textContent = contextTitle;
        const listEl = box.querySelector('#a3k-cfg-modal-list');
        errors.forEach((errText) => {
            const li = document.createElement('li');
            li.style.marginBottom = '4px';
            li.textContent = errText;
            listEl.appendChild(li);
        });

        box.querySelector('#a3k-cfg-modal-ok').addEventListener('click', () => {
            dismissOverlayModal('a3k-config-alert-overlay');
            openConfigDrawer();
        });

        setTimeout(() => {
            try {
                window.alert(nativeAlertMsg);
            } catch (_) {}
        }, 80);
    }

    function ensureCurrentConfigValidOrPopup(actionLabel = '无法启动') {
        const check = validateConfigValues(config);
        if (!check.valid) {
            setPersistedAutoState(false);
            refreshIdleOrScanTelemetry();
            setStatus(`配置未完成或有误（${check.errors[0]}），请在设置面板中修正。`);
            showConfigValidationPopup(check.errors, `${actionLabel}：请检查设置`);
            return false;
        }
        return true;
    }

    // =========================================================================
    // 超时看门狗引擎 (单篇周期累计，完成整篇文章后自动清零)
    // =========================================================================

    function buildWatchdogStepKey(snap) {
        const lessonKey = getCurrentLessonKey();
        const path = location.pathname.toLowerCase();
        if (!snap || !snap.stepType || snap.stepType === 'unknown') {
            return `${lessonKey}::${path}::unrendered`;
        }
        let subKey = '';
        if (snap.stepType === 'reading_only' && snap.reading && snap.reading.pagination) {
            subKey = `p${snap.reading.pagination.currentPage}of${snap.reading.pagination.totalPages}`;
        } else if (
            snap.stepType === 'transition_next_question' ||
            snap.stepType === 'transition_try_again' ||
            snap.stepType === 'multiple_choice'
        ) {
            const plan = lessonPlansStore[lessonKey];
            const parsedQ = parseQuestionProgress(snap.panelText || '').qNum;
            const qNum = (plan && plan.lastActiveQNum) || parsedQ || 1;
            subKey = `q${qNum}`;
        }
        return `${lessonKey}::${path}::${snap.stepType}::${subKey}`;
    }

    function syncWatchdogForArticleAndStep(snap) {
        if (!isLessonPage()) return;
        const currentLessonKey = getCurrentLessonKey();

        if (watchdogState.lessonKey && watchdogState.lessonKey !== currentLessonKey && !watchdogState.pausedByWatchdog) {
            resetWatchdogCounters(true, currentLessonKey);
            return;
        }
        if (!watchdogState.lessonKey) {
            watchdogState.lessonKey = currentLessonKey;
        }

        if (!snap || snap.stepType === 'unknown' || snap.stepType === 'not_lesson') return;
        unknownRenderStreak = 0;
    }

    function showWatchdogTimeoutAlert(stepLabel, maxGuard, maxReload) {
        dismissOverlayModal('a3k-watchdog-alert-overlay');

        const summaryMsg = [
            `[v${PROJECT_VERSION}] 超时保护已暂停运行`,
            '',
            `卡住环节：${stepLabel}`,
            `守护超时次数：${maxGuard} / ${maxGuard}`,
            `连续刷新次数：${maxReload} / ${maxReload}`,
            '',
            '页面在多次强制刷新后仍未能正常推进或加载。',
            '脚本已自动暂停并关闭自动运行，请手动检查网络或页面状态后，点击面板上的「自动运行」恢复。'
        ].join('\n');

        const overlay = document.createElement('div');
        overlay.id = 'a3k-watchdog-alert-overlay';
        overlay.style.cssText = [
            'position: fixed',
            'inset: 0',
            'z-index: 2147483647',
            'background: rgba(0, 0, 0, 0.28)',
            'backdrop-filter: blur(8px)',
            '-webkit-backdrop-filter: blur(8px)',
            'display: flex',
            'align-items: center',
            'justify-content: center',
            'font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Microsoft YaHei", sans-serif'
        ].join(';');

        const box = document.createElement('div');
        box.style.cssText = [
            'width: 450px',
            'max-width: 92vw',
            'background: #FFFFFF',
            'color: #1D1D1F',
            'border: 1px solid rgba(162, 170, 173, 0.45)',
            'border-radius: 18px',
            'box-shadow: 0 24px 60px rgba(0, 0, 0, 0.18), 0 4px 16px rgba(0, 0, 0, 0.06)',
            'padding: 22px 24px',
            'line-height: 1.6',
            'font-size: 13.5px'
        ].join(';');

        box.innerHTML = `
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;padding-bottom:10px;border-bottom:1px solid rgba(162,170,173,0.3);">
                <strong style="color:#D70015;font-size:15.5px;font-weight:600;">连续刷新超时 · 脚本已自动暂停</strong>
                <span style="font-size:11px;background:#FFEBEA;color:#D70015;border:1px solid #FFBAB6;padding:2px 8px;border-radius:999px;font-weight:600;">已暂停</span>
            </div>
            <div style="color:#515154;margin-bottom:12px;">
                当前文章的下一步守护重试与强制刷新次数均已达到设定上限，页面仍未正常跳转。为避免无限循环，已自动关闭自动运行。
            </div>
            <div style="background:#F5F5F7;border:1px solid rgba(162,170,173,0.35);border-radius:12px;padding:11px 14px;margin-bottom:18px;font-size:12.5px;color:#1D1D1F;">
                <div>卡住位置：<strong id="a3k-wd-modal-step" style="color:#000000;"></strong></div>
                <div>守护超时：<strong style="color:#B25000;">${maxGuard} / ${maxGuard}</strong></div>
                <div>刷新超时：<strong style="color:#D70015;">${maxReload} / ${maxReload}</strong></div>
            </div>
            <div style="display:flex;gap:10px;justify-content:flex-end;">
                <button id="a3k-wd-btn-ack" type="button" style="padding:8px 16px;background:#F2F2F7;color:#1D1D1F;border:1px solid #A2AAAD;border-radius:980px;cursor:pointer;font-weight:500;font-size:13px;">关闭并保持暂停</button>
                <button id="a3k-wd-btn-resume" type="button" style="padding:8px 18px;background:#0071E3;color:#FFFFFF;border:none;border-radius:980px;cursor:pointer;font-weight:600;font-size:13px;">重置计数并恢复自动运行</button>
            </div>
        `;

        overlay.appendChild(box);
        document.body.appendChild(overlay);

        const stepSpan = box.querySelector('#a3k-wd-modal-step');
        if (stepSpan) stepSpan.textContent = stepLabel;

        box.querySelector('#a3k-wd-btn-ack').addEventListener('click', () => {
            dismissOverlayModal('a3k-watchdog-alert-overlay');
        });

        box.querySelector('#a3k-wd-btn-resume').addEventListener('click', () => {
            if (!ensureCurrentConfigValidOrPopup('无法恢复自动运行')) return;
            resetWatchdogCounters(true, getCurrentLessonKey());
            setPersistedAutoState(true);
            nextScanAt = Date.now() + 800;
            refreshIdleOrScanTelemetry();
            setStatus('超时计数已重置，已恢复连续自动运行。');
        });

        setTimeout(() => {
            try {
                window.alert(summaryMsg);
            } catch (_) {}
        }, 120);
    }

    function recordWatchdogGuardAttempt(stepKey, stepLabel, countFirstImmediately = false) {
        const maxGuard = Math.max(1, Number(config.maxGuardRetries) || 10);
        const maxReload = Math.max(1, Number(config.maxReloadRetries) || 3);
        const currentLessonKey = getCurrentLessonKey();

        if (watchdogState.lessonKey !== currentLessonKey) {
            watchdogState.lessonKey = currentLessonKey;
            watchdogState.guardCount = 0;
            watchdogState.reloadCount = 0;
        }

        if (watchdogState.activeStepKey !== stepKey) {
            watchdogState.activeStepKey = stepKey;
            watchdogState.activeStepLabel = stepLabel;
            watchdogState.stepInitialAttemptDone = true;
            if (countFirstImmediately) {
                watchdogState.guardCount += 1;
            }
            saveWatchdogState();
            if (!countFirstImmediately) return false;
        } else if (!watchdogState.stepInitialAttemptDone && !countFirstImmediately) {
            watchdogState.stepInitialAttemptDone = true;
            watchdogState.activeStepLabel = stepLabel;
            saveWatchdogState();
            return false;
        } else {
            watchdogState.guardCount += 1;
            watchdogState.activeStepLabel = stepLabel;
            saveWatchdogState();
        }

        if (watchdogState.guardCount < maxGuard) {
            return false;
        }

        if (watchdogState.reloadCount < maxReload) {
            watchdogState.reloadCount += 1;
            const curReload = watchdogState.reloadCount;
            watchdogState.guardCount = 0;
            watchdogState.stepInitialAttemptDone = false;
            saveWatchdogState();

            const msg = `[${stepLabel}] 守护超时已达 ${maxGuard}/${maxGuard} 次，正在执行第 ${curReload}/${maxReload} 次强制刷新...`;
            setTelemetryMode('POPUP', `强制刷新页面 (${curReload}/${maxReload})...`);
            setStatus(msg);

            setTimeout(() => {
                window.location.reload();
            }, 350);
            return true;
        }

        watchdogState.guardCount = maxGuard;
        watchdogState.pausedByWatchdog = true;
        saveWatchdogState();

        setPersistedAutoState(false);
        setTelemetryMode('TIMEOUT', `超时已暂停（刷新 ${maxReload}/${maxReload} 次仍未推进）`);
        setStatus(`[超时保护暂停] 卡在「${stepLabel}」且连续强制刷新 ${maxReload} 次仍未响应，已自动关闭自动运行。`);

        showWatchdogTimeoutAlert(stepLabel, maxGuard, maxReload);
        return true;
    }

    // =========================================================================
    // 课前首答/二答双正确率预排引擎 & RESULTS TABLE 官方成绩表监控验真
    // =========================================================================

    function stripOptionPrefix(text) {
        return String(text || '')
            .replace(/^[A-D][\.\)\:\-\s]+/i, '')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function shuffleArrayInPlace(arr) {
        for (let i = arr.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            const tmp = arr[i];
            arr[i] = arr[j];
            arr[j] = tmp;
        }
        return arr;
    }

    function sampleQuestionCountInRange(total, minPct, maxPct, lowerBoundCount = 0) {
        const lo = Math.min(100, Math.max(0, Number(minPct) ?? 75));
        const hi = Math.min(100, Math.max(lo, Number(maxPct) ?? 100));

        const validCounts = [];
        for (let k = lowerBoundCount; k <= total; k++) {
            const pct = (k / total) * 100;
            if (pct >= lo - 0.01 && pct <= hi + 0.01) {
                validCounts.push(k);
            }
        }

        if (validCounts.length > 0) {
            return validCounts[Math.floor(Math.random() * validCounts.length)];
        }

        const sampledPct = lo + Math.random() * (hi - lo);
        const exact = (sampledPct / 100) * total;
        const base = Math.floor(exact);
        const candidate = base + (Math.random() < exact - base ? 1 : 0);
        return Math.max(lowerBoundCount, Math.min(total, candidate));
    }

    function buildFreshLessonPlan(qTotal = 8) {
        const total = Math.max(1, Number(qTotal) || 8);
        const lo1 = Math.min(100, Math.max(0, Number(config.accMinPct) ?? 75));
        const hi1 = Math.min(100, Math.max(lo1, Number(config.accMaxPct) ?? 100));
        const lo2 = Math.min(100, Math.max(0, Number(config.acc2MinPct) ?? 88));
        const hi2 = Math.min(100, Math.max(lo2, Number(config.acc2MaxPct) ?? 100));

        const plannedCorrect = sampleQuestionCountInRange(total, lo1, hi1, 0);
        const wrongCount = total - plannedCorrect;

        const pool = [];
        for (let i = 1; i <= total; i++) pool.push(i);
        shuffleArrayInPlace(pool);

        const wrongQuestionNums = pool.slice(0, wrongCount).sort((a, b) => a - b);
        const plannedPct = Math.round((plannedCorrect / total) * 1000) / 10;

        const plannedSecondCorrect = sampleQuestionCountInRange(total, lo2, hi2, plannedCorrect);
        const secondWrongCount = Math.max(0, total - plannedSecondCorrect);

        const wrongSubsetPool = [...wrongQuestionNums];
        shuffleArrayInPlace(wrongSubsetPool);
        const secondTryWrongQuestionNums = wrongSubsetPool.slice(0, secondWrongCount).sort((a, b) => a - b);
        const plannedSecondPct = Math.round((plannedSecondCorrect / total) * 1000) / 10;

        return {
            qTotal: total,
            rangeSnapshot: `${lo1}-${hi1}|${lo2}-${hi2}`,
            plannedCorrect,
            plannedPct,
            wrongQuestionNums,
            plannedSecondCorrect,
            plannedSecondPct,
            secondTryWrongQuestionNums,
            firstTrySubmittedNums: [],
            secondTrySubmittedNums: [],
            firstTryOutcomes: {},
            secondTryOutcomes: {},
            officialResultsPct: null,
            officialSecondResultsPct: null,
            tableVerified: false,
            tableVerificationReport: '',
            statsCommitted: false,
            lastActiveQNum: null,
            cachedAnswers: {}
        };
    }

    function getOrInitLessonPlan(lessonKey, observedQTotal = null) {
        if (!lessonKey) return null;
        const expectedRangeTag = `${config.accMinPct}-${config.accMaxPct}|${config.acc2MinPct}-${config.acc2MaxPct}`;
        let plan = lessonPlansStore[lessonKey];

        if (!plan) {
            plan = buildFreshLessonPlan(observedQTotal || 8);
            lessonPlansStore[lessonKey] = plan;
            saveAllLessonPlans();
            return plan;
        }

        if (!Array.isArray(plan.secondTryWrongQuestionNums)) {
            plan.secondTryWrongQuestionNums = [];
            plan.secondTrySubmittedNums = [];
            plan.secondTryOutcomes = {};
            plan.plannedSecondCorrect = plan.qTotal || 8;
            plan.plannedSecondPct = 100;
        }

        const nothingAttemptedYet =
            (!Array.isArray(plan.firstTrySubmittedNums) || plan.firstTrySubmittedNums.length === 0) &&
            Object.keys(plan.cachedAnswers || {}).length === 0;

        if (nothingAttemptedYet) {
            const targetTotal = observedQTotal || plan.qTotal || 8;
            if (plan.rangeSnapshot !== expectedRangeTag || (observedQTotal && plan.qTotal !== observedQTotal)) {
                plan = buildFreshLessonPlan(targetTotal);
                lessonPlansStore[lessonKey] = plan;
                saveAllLessonPlans();
            }
        }

        return plan;
    }

    function findCachedCorrectOption(options, cachedEntry) {
        if (!cachedEntry || !Array.isArray(options) || options.length === 0) return null;

        if (cachedEntry.radioId) {
            const byId = options.find((o) => o.inputEl && o.inputEl.id === cachedEntry.radioId);
            if (byId) return byId;
        }

        if (cachedEntry.fullText) {
            const byFull = options.find((o) => o.text === cachedEntry.fullText);
            if (byFull) return byFull;
        }

        if (cachedEntry.cleanText) {
            const targetClean = cachedEntry.cleanText.toLowerCase();
            const byClean = options.find((o) => stripOptionPrefix(o.text).toLowerCase() === targetClean);
            if (byClean) return byClean;

            const bySub = options.find((o) => {
                const c = stripOptionPrefix(o.text).toLowerCase();
                return c.length > 8 && (c.includes(targetClean) || targetClean.includes(c));
            });
            if (bySub) return bySub;
        }

        return null;
    }

    /**
     * 深度监控并解析 RESPOND 结束后的 Results Table 表格数据
     */
    function inspectRespondResultsTable(container, panelText, fallbackTotal = 8) {
        let officialFirstPct = null;
        let officialSecondPct = null;
        let rowCount = 0;
        const rowFirstResults = {};
        const rowSecondResults = {};

        if (container) {
            const rows = Array.from(container.querySelectorAll('tr, [role="row"]'));
            for (const row of rows) {
                const rowTxt = (row.innerText || '').replace(/\s+/g, ' ').trim();
                if (!rowTxt) continue;

                if (/\bactivity\s+score\b/i.test(rowTxt)) {
                    const pctMatches = Array.from(rowTxt.matchAll(/(\d{1,3})\s*%/g)).map((m) =>
                        Math.min(100, Math.max(0, Number(m[1])))
                    );
                    if (pctMatches.length >= 2) {
                        officialFirstPct = pctMatches[0];
                        officialSecondPct = pctMatches[1];
                    } else if (pctMatches.length === 1) {
                        officialFirstPct = pctMatches[0];
                    }
                    continue;
                }

                const cells = Array.from(row.querySelectorAll('td, th, [role="cell"], [role="gridcell"]'));
                if (cells.length >= 4) {
                    const qIdxText = (cells[0].innerText || '').trim();
                    const qNum = parseInt(qIdxText, 10);
                    if (Number.isInteger(qNum) && qNum >= 1 && qNum <= 15) {
                        rowCount = Math.max(rowCount, qNum);
                        const secondCell = cells[cells.length - 1];
                        const secRaw = (secondCell.innerText || secondCell.textContent || '').trim();
                        const secIcon = secondCell.querySelector('svg, img, [aria-label], [title]');
                        const isDashPlaceholder = !secIcon && /^[\-\u2010-\u2015\u2212\s]*$/.test(secRaw);

                        if (isDashPlaceholder) {
                            rowFirstResults[qNum] = true;
                            rowSecondResults[qNum] = true;
                        } else {
                            rowFirstResults[qNum] = false;

                            const hintAttrs = [
                                secondCell.getAttribute('aria-label') || '',
                                secondCell.getAttribute('title') || '',
                                secIcon?.getAttribute('aria-label') || '',
                                secIcon?.getAttribute('title') || '',
                                secIcon?.getAttribute('alt') || '',
                                secIcon?.getAttribute('data-testid') || '',
                                typeof secIcon?.className === 'string' ? secIcon.className : ''
                            ]
                                .join(' ')
                                .toLowerCase();

                            if (/\b(incorrect|wrong|error|fail|cross|close|false)\b/.test(hintAttrs)) {
                                rowSecondResults[qNum] = false;
                            } else if (/\b(correct|right|check|success|pass|true)\b/.test(hintAttrs)) {
                                rowSecondResults[qNum] = true;
                            } else if (secIcon) {
                                const computed = window.getComputedStyle(secIcon);
                                const colorStr = `${computed.color} ${computed.fill}`;
                                const rgbMatch = colorStr.match(/rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
                                if (rgbMatch) {
                                    const r = Number(rgbMatch[1]);
                                    const g = Number(rgbMatch[2]);
                                    if (r > 165 && g < 105) {
                                        rowSecondResults[qNum] = false;
                                    } else if (g > 115 && g > r) {
                                        rowSecondResults[qNum] = true;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        if (officialFirstPct === null && panelText) {
            const tailMatch = panelText.match(/Activity\s+Score([\s\S]{0,160})/i);
            if (tailMatch) {
                const pcts = Array.from(tailMatch[1].matchAll(/(\d{1,3})\s*%/g)).map((m) =>
                    Math.min(100, Math.max(0, Number(m[1])))
                );
                if (pcts.length >= 2) {
                    officialFirstPct = pcts[0];
                    officialSecondPct = pcts[1];
                } else if (pcts.length === 1) {
                    officialFirstPct = pcts[0];
                }
            }
        }

        const totalQuestions = rowCount > 0 ? rowCount : Math.max(1, fallbackTotal || 8);
        const firstKeys = Object.keys(rowFirstResults);

        let rowDerivedFirstPct = null;
        if (firstKeys.length >= totalQuestions) {
            const c1 = firstKeys.filter((k) => rowFirstResults[k] === true).length;
            rowDerivedFirstPct = Math.round((c1 / totalQuestions) * 1000) / 10;
            if (officialFirstPct === null) {
                officialFirstPct = rowDerivedFirstPct;
            }
        }

        const ptsMatch = (panelText || '').match(/earned\s+(\d+)\s+points?\s+in\s+the\s+activity/i);
        if (ptsMatch && officialSecondPct === null && (firstKeys.length >= totalQuestions || officialFirstPct !== null)) {
            const earnedPts = Number(ptsMatch[1]);
            const c1 =
                firstKeys.length >= totalQuestions
                    ? firstKeys.filter((k) => rowFirstResults[k] === true).length
                    : Math.round(((officialFirstPct || 0) / 100) * totalQuestions);
            const c2 = Math.max(0, Math.min(totalQuestions - c1, earnedPts - 2 * c1));
            officialSecondPct = Math.round(((c1 + c2) / totalQuestions) * 1000) / 10;
        }

        if (officialSecondPct === null && Object.keys(rowSecondResults).length >= totalQuestions) {
            const cFinal = Object.keys(rowSecondResults).filter((k) => rowSecondResults[k] === true).length;
            officialSecondPct = Math.round((cFinal / totalQuestions) * 1000) / 10;
        }

        return {
            totalQuestions,
            officialFirstPct,
            officialSecondPct,
            rowDerivedFirstPct,
            rowFirstResults,
            rowSecondResults
        };
    }

    /**
     * 将过程记录正确率、课前计划正确率与官方 Results Table 进行真实性核验对比并自动校准
     */
    function verifyAndCalibrateWithResultsTable(plan, container, panelText) {
        if (!plan) return '';
        const tableData = inspectRespondResultsTable(container, panelText, plan.qTotal || 8);

        if (tableData.totalQuestions && tableData.totalQuestions !== plan.qTotal) {
            plan.qTotal = tableData.totalQuestions;
        }
        const denom = Math.max(1, plan.qTotal || 8);

        const rec1Keys = Object.keys(plan.firstTryOutcomes || {});
        const recorded1stPct =
            rec1Keys.length > 0
                ? Math.round((rec1Keys.filter((k) => plan.firstTryOutcomes[k]).length / denom) * 1000) / 10
                : null;

        Object.keys(tableData.rowFirstResults).forEach((q) => {
            plan.firstTryOutcomes[q] = tableData.rowFirstResults[q];
        });
        Object.keys(tableData.rowSecondResults).forEach((q) => {
            plan.secondTryOutcomes[q] = tableData.rowSecondResults[q];
        });

        const verified1stPct =
            tableData.rowDerivedFirstPct !== null
                ? tableData.rowDerivedFirstPct
                : tableData.officialFirstPct !== null
                ? tableData.officialFirstPct
                : recorded1stPct;

        let rec2FinalCorrect = 0;
        for (let i = 1; i <= denom; i++) {
            if (plan.firstTryOutcomes[i] === true) {
                rec2FinalCorrect += 1;
            } else if (plan.secondTryOutcomes && plan.secondTryOutcomes[i] === true) {
                rec2FinalCorrect += 1;
            } else if (
                plan.firstTryOutcomes[i] === false &&
                (!plan.secondTryOutcomes || plan.secondTryOutcomes[i] === undefined) &&
                !plan.secondTryWrongQuestionNums.includes(i)
            ) {
                rec2FinalCorrect += 1;
            }
        }
        const recorded2ndPct = Math.round((rec2FinalCorrect / denom) * 1000) / 10;

        const verified2ndPct =
            tableData.officialSecondPct !== null ? tableData.officialSecondPct : recorded2ndPct;

        if (verified1stPct !== null) {
            plan.officialResultsPct = verified1stPct;
        }
        if (verified2ndPct !== null) {
            plan.officialSecondResultsPct = verified2ndPct;
        }

        const matchPlan1st =
            verified1stPct !== null && Math.abs(verified1stPct - plan.plannedPct) <= 1.1;
        const matchRec1st =
            verified1stPct !== null && recorded1stPct !== null && Math.abs(verified1stPct - recorded1stPct) <= 1.1;

        const tag1st = matchPlan1st && (recorded1stPct === null || matchRec1st)
            ? '数据一致'
            : '已按官方表校准';

        const report = [
            `[成绩表验真：${tag1st}]`,
            `首答 -> 官方表: ${tableData.officialFirstPct ?? verified1stPct ?? '--'}% | 过程记录: ${
                recorded1stPct ?? '--'
            }% | 计划: ${plan.plannedPct}%`,
            `二答 -> 官方表: ${tableData.officialSecondPct ?? verified2ndPct ?? '--'}% | 计划: ${
                plan.plannedSecondPct
            }% (${(verified2ndPct ?? 100) < 99.9 ? '未全对' : '全部答对'})`
        ].join('\n');

        plan.tableVerified = true;
        plan.tableVerificationReport = report;
        saveAllLessonPlans();
        return report;
    }

    function commitArticleStatsOnce(lessonKey, lid) {
        const plan = getOrInitLessonPlan(lessonKey);
        const canonicalLid = String(lid || lessonKey);
        markLidFinishedInSession(canonicalLid);

        // 单篇文章完成时自动重置本篇超时计数器
        resetWatchdogCounters(true, '');

        if (stats.completedLids.includes(canonicalLid) || (plan && plan.statsCommitted)) {
            return;
        }

        const denom = Math.max(1, (plan && plan.qTotal) || 8);

        let article1stAccPct = null;
        if (plan && typeof plan.officialResultsPct === 'number') {
            article1stAccPct = plan.officialResultsPct;
        } else if (plan && plan.firstTryOutcomes && Object.keys(plan.firstTryOutcomes).length > 0) {
            const vals = Object.values(plan.firstTryOutcomes);
            const corr = vals.filter(Boolean).length;
            article1stAccPct = Math.round((corr / Math.max(vals.length, denom)) * 1000) / 10;
        } else if (plan && typeof plan.plannedPct === 'number') {
            article1stAccPct = plan.plannedPct;
        }

        let article2ndAccPct = null;
        if (plan && typeof plan.officialSecondResultsPct === 'number') {
            article2ndAccPct = plan.officialSecondResultsPct;
        } else if (plan && plan.firstTryOutcomes && Object.keys(plan.firstTryOutcomes).length > 0) {
            let finalCorr = 0;
            for (let i = 1; i <= denom; i++) {
                if (plan.firstTryOutcomes[i] === true) {
                    finalCorr += 1;
                } else if (plan.secondTryOutcomes && plan.secondTryOutcomes[i] === true) {
                    finalCorr += 1;
                } else if (
                    plan.firstTryOutcomes[i] === false &&
                    (!plan.secondTryOutcomes || plan.secondTryOutcomes[i] === undefined) &&
                    !(plan.secondTryWrongQuestionNums || []).includes(i)
                ) {
                    finalCorr += 1;
                }
            }
            article2ndAccPct = Math.round((finalCorr / denom) * 1000) / 10;
        } else if (plan && typeof plan.plannedSecondPct === 'number') {
            article2ndAccPct = plan.plannedSecondPct;
        }

        stats.completedLids.push(canonicalLid);
        stats.lessonsCompleted += 1;

        if (typeof article1stAccPct === 'number') {
            stats.lessonAccuracies.push(article1stAccPct);
        }
        if (typeof article2ndAccPct === 'number') {
            stats.secondTryAccuracies.push(article2ndAccPct);
            if (article2ndAccPct < 99.9) {
                stats.secondTryImperfectLessons = (Number(stats.secondTryImperfectLessons) || 0) + 1;
            }
        }

        if (plan) {
            plan.statsCommitted = true;
            saveAllLessonPlans();
        }
        saveStats();
    }

    // =========================================================================
    // 拟人随机等待时间引擎
    // =========================================================================

    function randomIntBetween(minVal, maxVal) {
        const lo = Math.ceil(Math.min(minVal, maxVal));
        const hi = Math.floor(Math.max(minVal, maxVal));
        return Math.floor(lo + Math.random() * (hi - lo + 1));
    }

    function humanizedDelayMs(minSec, maxSec, contentLengthFactor = 1.0) {
        const lo = Math.max(1, Number(minSec) || 5) * 1000;
        const hi = Math.max(lo + 500, (Number(maxSec) || 15) * 1000);
        const span = hi - lo;

        const bell = (Math.random() + Math.random()) / 2;
        const skew = Math.pow(Math.random(), 1.35);
        const ratio = 0.55 * bell + 0.45 * skew;

        let ms = lo + span * ratio;
        const clampedFactor = Math.min(1.25, Math.max(0.85, Number(contentLengthFactor) || 1.0));
        ms *= clampedFactor;

        if (Math.random() < 0.18) {
            ms *= 1 + (0.08 + Math.random() * 0.12);
        }
        ms += Math.floor((Math.random() - 0.5) * 780);

        return Math.max(Math.round(lo * 0.85), Math.round(ms));
    }

    function waitWithCountdown(durationMs, labelText, mode = 'WAIT') {
        return new Promise((resolve) => {
            const now = Date.now();
            timerState.mode = mode;
            timerState.label = labelText;
            timerState.startTime = now;
            timerState.endTime = now + Math.max(200, durationMs);

            let finished = false;
            const finish = () => {
                if (finished) return;
                finished = true;
                timerState.skipResolver = null;
                clearTimeout(tid);
                resolve();
            };

            const tid = setTimeout(finish, Math.max(200, durationMs));
            timerState.skipResolver = finish;
            renderTelemetry();
        });
    }

    function setTelemetryMode(mode, labelText) {
        timerState.mode = mode;
        timerState.label = labelText;
        timerState.startTime = Date.now();
        timerState.endTime = 0;
        timerState.skipResolver = null;
        renderTelemetry();
    }

    function parseQuestionProgress(panelText) {
        const m1 = panelText.match(/question\s+(\d+)\s+of\s+(\d+)/i);
        if (m1) {
            return { qNum: Number(m1[1]), qTotal: Number(m1[2]) };
        }
        const mQ = panelText.match(/question\s+(\d+)/i);
        const mSlash = panelText.match(/\b(\d+)\s*\/\s*(\d+)\b/);
        if (mQ && mSlash) {
            return { qNum: Number(mQ[1]), qTotal: Number(mSlash[2]) };
        }
        if (mSlash && Number(mSlash[2]) >= 4 && Number(mSlash[2]) <= 15) {
            return { qNum: Number(mSlash[1]), qTotal: Number(mSlash[2]) };
        }
        if (mQ) {
            return { qNum: Number(mQ[1]), qTotal: 8 };
        }
        return { qNum: 1, qTotal: 8 };
    }

    // =========================================================================
    // 蓝思值 (LEXILE) 写作分级引擎 + 自定义提示词覆盖
    // =========================================================================

    function describeLexileBand(rawScore) {
        const score = parseInt(String(rawScore).replace(/[^0-9]/g, ''), 10) || 850;
        if (score <= 400) return `${score}L (入门级 / 小学低段)`;
        if (score <= 650) return `${score}L (基础级 / 小学高段)`;
        if (score <= 850) return `${score}L (中级 / 初中水平)`;
        if (score <= 1050) return `${score}L (中高级 / 高中低段)`;
        if (score <= 1250) return `${score}L (高级 / 高中高段)`;
        return `${score}L (进阶学术 / 大学预备)`;
    }

    function buildWritingStyleDirective() {
        const custom = (config.customWritingPrompt || '').trim();
        if (custom.length > 0) {
            return `Custom Writing Style Directive (follow strictly): ${custom}`;
        }

        const score = parseInt(String(config.lexileScore).replace(/[^0-9]/g, ''), 10) || 850;

        if (score <= 400) {
            return `Target Student Lexile Level: ${score}L (Beginner). Write using only very simple everyday words (CEFR A1-A2) and short sentences (6-10 words per sentence). Connect ideas only with basic words like "and", "but", or "because". Do not use complex clauses or academic vocabulary.`;
        }
        if (score <= 650) {
            return `Target Student Lexile Level: ${score}L (Elementary). Write in simple, clear sentences (8-13 words per sentence, CEFR A2). Use common everyday vocabulary and basic connectors ("because", "so", "when", "also"). Avoid abstract or formal academic terms.`;
        }
        if (score <= 850) {
            return `Target Student Lexile Level: ${score}L (Middle Grade). Write like a natural middle-school student (CEFR B1, 10-16 words per sentence). Mix simple and straightforward compound sentences, use clear transitions ("For example", "Also", "However"), paraphrase facts plainly, and avoid stiff academic jargon.`;
        }
        if (score <= 1050) {
            return `Target Student Lexile Level: ${score}L (Upper Middle / Early High School). Write with solid student fluency (CEFR B1+/B2, 12-18 words per sentence). Use varied sentence openings, clear cause-and-effect transitions ("In addition", "Therefore", "On the other hand"), and cite specific article facts naturally without sounding robotic.`;
        }
        if (score <= 1250) {
            return `Target Student Lexile Level: ${score}L (High School). Write cohesive, well-reasoned prose (CEFR B2, 14-20 words per sentence) using relative clauses and precise topic vocabulary appropriate for an upper high-school reader, while maintaining a genuine student voice.`;
        }
        return `Target Student Lexile Level: ${score}L (Advanced). Write articulate, analytical prose (CEFR C1) synthesizing multiple details from the text with mature syntax and precise vocabulary, while avoiding cliche AI phrases (such as "delve", "tapestry", or "testament").`;
    }

    // =========================================================================
    // DOM 辅助函数与 REACT / TINYMCE 原生交互控制
    // =========================================================================

    function isVisible(el) {
        if (!el) return false;
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
            return false;
        }
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    }

    function isButtonDisabled(btn) {
        if (!btn) return true;
        return (
            Boolean(btn.disabled) ||
            btn.getAttribute('aria-disabled') === 'true' ||
            btn.classList.contains('Mui-disabled')
        );
    }

    function simulateNativeClick(el) {
        if (!el) return;
        const rect = el.getBoundingClientRect();
        const cx = rect.width > 0 ? Math.round(rect.left + rect.width * 0.6) : 0;
        const cy = rect.height > 0 ? Math.round(rect.top + rect.height * 0.5) : 0;

        const mouseInit = {
            bubbles: true,
            cancelable: true,
            composed: true,
            clientX: cx,
            clientY: cy,
            screenX: cx,
            screenY: cy,
            button: 0,
            buttons: 1
        };

        try {
            el.dispatchEvent(new PointerEvent('pointerover', { ...mouseInit, pointerType: 'mouse' }));
            el.dispatchEvent(new PointerEvent('pointermove', { ...mouseInit, pointerType: 'mouse' }));
        } catch (_) {}

        el.dispatchEvent(new MouseEvent('mouseover', mouseInit));
        el.dispatchEvent(new MouseEvent('mousemove', mouseInit));

        try {
            el.dispatchEvent(new PointerEvent('pointerdown', { ...mouseInit, pointerType: 'mouse' }));
        } catch (_) {}
        el.dispatchEvent(new MouseEvent('mousedown', mouseInit));

        if (typeof el.focus === 'function') {
            try {
                el.focus({ preventScroll: true });
            } catch (_) {}
        }

        try {
            el.dispatchEvent(new PointerEvent('pointerup', { ...mouseInit, buttons: 0, pointerType: 'mouse' }));
        } catch (_) {}
        el.dispatchEvent(new MouseEvent('mouseup', { ...mouseInit, buttons: 0 }));

        if (typeof el.click === 'function') {
            el.click();
        } else {
            el.dispatchEvent(new MouseEvent('click', { ...mouseInit, buttons: 0, detail: 1 }));
        }
    }

    function activateMuiRadioInput(inputEl, scopeRoot = document) {
        if (!inputEl) return false;

        let assocLabel = null;
        if (inputEl.id) {
            assocLabel =
                scopeRoot.querySelector(`label[for="${CSS.escape(inputEl.id)}"]`) ||
                document.querySelector(`label[for="${CSS.escape(inputEl.id)}"]`);
        }
        if (!assocLabel) {
            assocLabel = inputEl.closest('label');
        }
        if (assocLabel) {
            simulateNativeClick(assocLabel);
        }

        if (typeof inputEl.click === 'function') {
            inputEl.click();
        }

        if (inputEl.tagName === 'INPUT' && !inputEl.checked) {
            const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'checked')?.set;
            if (nativeSetter) {
                nativeSetter.call(inputEl, true);
            }
            const tracker = inputEl._valueTracker;
            if (tracker && typeof tracker.setValue === 'function') {
                tracker.setValue('false');
            }
            inputEl.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
            inputEl.dispatchEvent(new Event('input', { bubbles: true }));
            inputEl.dispatchEvent(new Event('change', { bubbles: true }));
        }

        return true;
    }

    function getScrollableTargets(rootPane) {
        const targets = new Set();
        if (!rootPane) return [];

        if (rootPane.scrollHeight > rootPane.clientHeight + 8) {
            targets.add(rootPane);
        }

        let cur = rootPane.parentElement;
        while (cur && cur !== document.body && cur !== document.documentElement) {
            if (cur.scrollHeight > cur.clientHeight + 8) {
                const ov = window.getComputedStyle(cur).overflowY;
                if (ov === 'auto' || ov === 'scroll' || ov === 'overlay') {
                    targets.add(cur);
                }
            }
            cur = cur.parentElement;
        }

        rootPane.querySelectorAll('div, section, article, main').forEach((child) => {
            if (child.scrollHeight > child.clientHeight + 20) {
                const ov = window.getComputedStyle(child).overflowY;
                if (ov === 'auto' || ov === 'scroll' || ov === 'overlay') {
                    targets.add(child);
                }
            }
        });

        if (targets.size === 0) {
            targets.add(rootPane);
        }
        return Array.from(targets);
    }

    async function scrollRightPanelToBottom(targetEl) {
        const panel = document.querySelector('#instructional_panel');
        const boxes = getScrollableTargets(panel || getActiveTodoContainer());

        for (const box of boxes) {
            box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' });
        }
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' });
        await sleep(450);

        if (targetEl && typeof targetEl.scrollIntoView === 'function') {
            targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
            await sleep(250);
        }
    }

    function navigateToHomePage() {
        const homeLink =
            document.querySelector('a[href="/home"]') ||
            document.querySelector('a[href*="/home"]') ||
            document.querySelector('a[aria-label*="Achieve 3000" i]') ||
            document.querySelector('a[aria-label*="Literacy logo" i]');

        if (homeLink) {
            simulateNativeClick(homeLink);
        }

        setTimeout(() => {
            if (isLessonPage()) {
                window.location.assign(window.location.origin + '/home');
            }
        }, 900);
    }

    function navigateToMyLessonsPage() {
        window.location.assign(window.location.origin + '/my_lessons');
    }

    // =========================================================================
    // /my_lessons 5 步课程自动筛选与连续队列调度器
    // =========================================================================

    let myLessonsPageEnteredAt = Date.now();
    let triedMyLessonsTabs = new Set();

    function scanEligible5StepLessonsOnDashboard() {
        const stepAnchors = Array.from(
            document.querySelectorAll('a[id^="myLessonStepButton-"], a[href*="/lesson?"], a[href*="/lesson/"]')
        );

        const seenRows = new Set();
        const candidates = [];

        for (const anchor of stepAnchors) {
            const row =
                anchor.closest('tr, [role="row"], [class*="DataGrid-row"], [class*="MuiTableRow"]') ||
                anchor.parentElement?.parentElement;
            if (!row || seenRows.has(row)) continue;
            seenRows.add(row);

            const rowText = (row.innerText || '').replace(/\s+/g, ' ').trim();
            if (!rowText) continue;

            if (!/\b5-step\s+lesson\b/i.test(rowText)) {
                continue;
            }

            const titleLink =
                row.querySelector('a[href*="/lesson?"], a[href*="/lesson/"]') || anchor;
            const stepBtn =
                row.querySelector('[id^="myLessonStepButton-"]') || titleLink;

            const href = titleLink.getAttribute('href') || stepBtn.getAttribute('href') || '';
            let lid = '';
            const lidMatch = href.match(/[?&]lid=(\d+)/i) || (stepBtn.id || '').match(/myLessonStepButton-(\d+)/i);
            if (lidMatch) {
                lid = lidMatch[1];
            }

            const mainKey = lid ? `${lid}_main` : '';
            if (
                (lid && sessionFinishedLids.has(lid)) ||
                (mainKey && sessionFinishedLids.has(mainKey)) ||
                (lid && stats.completedLids.includes(lid)) ||
                (mainKey && stats.completedLids.includes(mainKey))
            ) {
                continue;
            }

            const stepLabel = (stepBtn.innerText || stepBtn.getAttribute('aria-label') || '').trim();
            const isUnfinishedMainStep = /^(ready|read|respond|reflect|write)$/i.test(stepLabel);

            if (stepBtn !== titleLink && !isUnfinishedMainStep) {
                continue;
            }
            if (/\b(completed|100%)\b/i.test(stepLabel)) {
                continue;
            }

            const lessonTitle = (titleLink.innerText || '').replace(/,\s*Lesson$/i, '').trim() || `课程 ${lid}`;

            candidates.push({
                lid,
                title: lessonTitle,
                nextStep: stepLabel || 'Ready',
                row,
                stepBtn,
                titleLink,
                href
            });
        }

        return candidates;
    }

    async function handleMyLessonsAutoQueue(manualSinglePick = false) {
        if (watchdogState.pausedByWatchdog) return;
        const wantPickOnce = manualSinglePick || Boolean(GM_getValue('a3k_pick_once_on_mylessons', false));
        if (!autoEnabled && !wantPickOnce) return;
        if (isRunning) return;

        const runToken = autoRunGeneration;
        isRunning = true;
        try {
            const completedTab = document.getElementById('dashboard-scrollable-auto-tab-3');
            const classLessonsTab = document.getElementById('dashboard-scrollable-auto-tab-0');
            if (completedTab && completedTab.getAttribute('aria-selected') === 'true' && classLessonsTab) {
                setTelemetryMode('QUEUE', '正在切换至班级课程标签页...');
                simulateNativeClick(classLessonsTab);
                await sleep(1200);
                return;
            }

            const candidates = scanEligible5StepLessonsOnDashboard();

            if (candidates.length > 0) {
                const chosen = candidates[0];
                GM_setValue('a3k_pick_once_on_mylessons', false);
                triedMyLessonsTabs.clear();
                resetWatchdogCounters(true, chosen.lid ? `${chosen.lid}_main` : '');

                if (chosen.lid) {
                    getOrInitLessonPlan(`${chosen.lid}_main`, 8);
                }

                setStatus(
                    `已匹配下一篇 5 步课程：「${chosen.title}」(lid=${chosen.lid || '?'}, 当前环节: ${chosen.nextStep})，准备进入...`
                );

                if (autoEnabled) {
                    await waitWithCountdown(
                        randomIntBetween(2000, 3600),
                        `即将打开：${chosen.title.slice(0, 18)}`,
                        'QUEUE'
                    );
                    if (!autoEnabled || runToken !== autoRunGeneration) return;
                }

                chosen.row.scrollIntoView({ behavior: 'smooth', block: 'center' });
                await sleep(300);

                const targetClickEl = chosen.stepBtn || chosen.titleLink;
                simulateNativeClick(targetClickEl);

                const targetHref = chosen.href;
                if (targetHref) {
                    setTimeout(() => {
                        if (isMyLessonsPage() && (autoEnabled || manualSinglePick)) {
                            const fullUrl = targetHref.startsWith('http')
                                ? targetHref
                                : window.location.origin + (targetHref.startsWith('/') ? '' : '/') + targetHref;
                            window.location.assign(fullUrl);
                        }
                    }, 1100);
                }
                return;
            }

            const hasGridMounted = Boolean(
                document.querySelector('[role="grid"], table, #dashboard-scrollable-auto-tabPanel-0')
            );
            const myLessonsElapsedMs = Date.now() - myLessonsPageEnteredAt;
            if (!hasGridMounted || myLessonsElapsedMs < 5500) {
                if (
                    !hasGridMounted &&
                    myLessonsElapsedMs >= 5500 &&
                    autoEnabled &&
                    Date.now() - lastMyLessonsWdTickAt >= SCAN_INTERVAL_MS - 150
                ) {
                    lastMyLessonsWdTickAt = Date.now();
                    if (
                        recordWatchdogGuardAttempt(
                            'my_lessons::grid_unrendered',
                            '/my_lessons 课程表格加载超时',
                            true
                        )
                    ) {
                        return;
                    }
                    setTelemetryMode('QUEUE', `等待课程列表加载 [${watchdogState.guardCount}/${config.maxGuardRetries}]...`);
                    setStatus(
                        `/my_lessons 课程表格尚未加载完成，巡检守护等待中 [守护超时 ${watchdogState.guardCount}/${config.maxGuardRetries}]...`
                    );
                    return;
                }
                setTelemetryMode('QUEUE', '等待课程列表加载...');
                setStatus('正在等待 /my_lessons 课程表格加载完成...');
                return;
            }

            const fallbackTabIds = ['dashboard-scrollable-auto-tab-2', 'dashboard-scrollable-auto-tab-1'];
            for (const tabId of fallbackTabIds) {
                if (!triedMyLessonsTabs.has(tabId)) {
                    triedMyLessonsTabs.add(tabId);
                    const tabEl = document.getElementById(tabId);
                    if (tabEl && tabEl.getAttribute('aria-selected') !== 'true') {
                        setTelemetryMode('QUEUE', `正在检索「${tabEl.innerText.trim()}」标签页...`);
                        setStatus(`当前列表无未完成课程，正在切换检索「${tabEl.innerText.trim()}」标签页...`);
                        simulateNativeClick(tabEl);
                        myLessonsPageEnteredAt = Date.now() - 2500;
                        await sleep(1400);
                        return;
                    }
                }
            }

            GM_setValue('a3k_pick_once_on_mylessons', false);
            setPersistedAutoState(false);
            setTelemetryMode('DONE', '所有 5 步课程均已完成');
            setStatus('未在 /my_lessons 中找到剩余未完成的 5-Step Lesson，自动队列已结束。');
        } finally {
            isRunning = false;
        }
    }

    // =========================================================================
    // 1. 弹窗处理器 (文章评分弹窗、核心词汇弹窗 & 提交确认 OK 弹窗)
    // =========================================================================

    function isOwnAssistantNode(el) {
        if (!el) return false;
        return (
            el.id === 'a3k-ai-assistant-panel' ||
            el.id === 'a3k-watchdog-alert-overlay' ||
            el.id === 'a3k-config-alert-overlay' ||
            Boolean(el.closest('#a3k-ai-assistant-panel')) ||
            Boolean(el.closest('#a3k-watchdog-alert-overlay')) ||
            Boolean(el.closest('#a3k-config-alert-overlay'))
        );
    }

    function findActiveModals() {
        const candidates = [];
        const primaryEl = document.getElementById('primaryContent');
        const instructionalEl = document.getElementById('instructional_panel');

        const isMainPageShell = (el) =>
            Boolean((primaryEl && el.contains(primaryEl)) || (instructionalEl && el.contains(instructionalEl)));

        // 通道 0：Achieve3000 官方通知确认对话框精确 ID 直连 (#infoDialogContainerMain / #infoDcontent / #infoDialogBtn)
        const infoDialogRoot = document.getElementById('infoDialogContainerMain');
        if (infoDialogRoot && isVisible(infoDialogRoot) && !isOwnAssistantNode(infoDialogRoot)) {
            const innerDialogPaper = infoDialogRoot.querySelector(
                '[role="dialog"], .MuiDialog-paper, [class*="MuiDialog-paper"]'
            );
            candidates.push(innerDialogPaper && isVisible(innerDialogPaper) ? innerDialogPaper : infoDialogRoot);
        } else {
            const infoBtnOrContent =
                document.getElementById('infoDialogBtn') || document.getElementById('infoDcontent');
            if (infoBtnOrContent && isVisible(infoBtnOrContent) && !isOwnAssistantNode(infoBtnOrContent)) {
                const dialogBox =
                    infoBtnOrContent.closest('[role="dialog"], .MuiDialog-paper, #infoDialogContainerMain') ||
                    infoBtnOrContent.parentElement;
                if (dialogBox && isVisible(dialogBox) && !isMainPageShell(dialogBox)) {
                    candidates.push(dialogBox);
                }
            }
        }

        // 通道 1：标准 ARIA Dialog 与 MUI Dialog Paper
        const standardDialogs = Array.from(
            document.querySelectorAll(
                '[role="dialog"], [role="alertdialog"], [aria-modal="true"], .MuiDialog-paper, [class*="MuiDialog-paper"], [class*="Dialog-paper"]'
            )
        ).filter((el) => isVisible(el) && !isOwnAssistantNode(el) && !isMainPageShell(el));
        candidates.push(...standardDialogs);

        // 通道 2：无 role="dialog" 的 MUI Modal / Portal 遮罩弹窗（提取非 Backdrop 的内层卡片）
        const modalRoots = Array.from(
            document.querySelectorAll(
                '.MuiModal-root, [class*="MuiModal-root"], [class*="Modal-root"], [class*="Dialog-root"], body > [role="presentation"]'
            )
        ).filter((el) => isVisible(el) && !isOwnAssistantNode(el) && !isMainPageShell(el));

        for (const root of modalRoots) {
            const innerCards = Array.from(
                root.querySelectorAll(
                    '.MuiPaper-root, [class*="MuiPaper"], [class*="Dialog"], [class*="Modal"], div'
                )
            ).filter((child) => {
                if (!isVisible(child) || isOwnAssistantNode(child) || isMainPageShell(child)) return false;
                const cls = String(child.className || '');
                if (/backdrop/i.test(cls) || child.getAttribute('aria-hidden') === 'true') return false;
                const rect = child.getBoundingClientRect();
                if (rect.width < 120 || rect.height < 60) return false;
                if (rect.width >= window.innerWidth * 0.96 && rect.height >= window.innerHeight * 0.96) return false;
                const hasBtn = Boolean(child.querySelector('button, [role="button"], input[type="button"], input[type="submit"]'));
                const txt = (child.innerText || '').trim();
                return hasBtn && txt.length > 0;
            });

            if (innerCards.length > 0) {
                const innermost = innerCards.filter(
                    (c) => !innerCards.some((other) => other !== c && c.contains(other))
                );
                candidates.push(...innermost);
            }
        }

        // 通道 3：由标题或关闭按钮节点向上回溯
        const titleEl = document.getElementById('dialogTitleText') || document.getElementById('dialogCloseButton');
        if (titleEl && isVisible(titleEl) && !isOwnAssistantNode(titleEl)) {
            const box =
                titleEl.closest('[role="dialog"], .MuiDialog-paper, [class*="Dialog-paper"], [class*="MuiPaper"], [class*="Modal"]') ||
                titleEl.parentElement?.parentElement;
            if (box && isVisible(box) && !isOwnAssistantNode(box) && !isMainPageShell(box)) {
                candidates.push(box);
            }
        }

        // 通道 4：居中浮动提交确认框兜底扫描（兼容自定义 React Portal 无类名白色提示卡片）
        if (candidates.length === 0) {
            const ackRegex = /thank\s+you\s+for\s+submitting|submitting\s+your\s+work|your\s+(work|response|answer)\s+has\s+been\s+(submitted|saved)|submission\s+(complete|received)/i;
            const portalDivs = Array.from(document.body ? document.body.querySelectorAll('div, section, aside') : []).filter(
                (el) => {
                    if (!isVisible(el) || isOwnAssistantNode(el) || isMainPageShell(el)) return false;
                    if (primaryEl && primaryEl.contains(el)) return false;
                    if (instructionalEl && instructionalEl.contains(el)) return false;
                    const txt = (el.innerText || '').trim();
                    if (!txt || txt.length > 420 || !ackRegex.test(txt)) return false;
                    const rect = el.getBoundingClientRect();
                    if (rect.width < 140 || rect.height < 60) return false;
                    if (rect.width >= window.innerWidth * 0.94 && rect.height >= window.innerHeight * 0.94) return false;
                    return Boolean(el.querySelector('button, [role="button"]'));
                }
            );
            candidates.push(...portalDivs);
        }

        const unique = Array.from(new Set(candidates));
        return unique.filter((el) => !unique.some((other) => other !== el && el.contains(other)));
    }

    function findDialogCloseButton(modalEl) {
        const byExactId =
            (modalEl && modalEl.querySelector('#dialogCloseButton')) || document.getElementById('dialogCloseButton');
        if (byExactId && isVisible(byExactId)) return byExactId;

        if (!modalEl) return null;
        const explicit = modalEl.querySelector(
            'button[aria-label*="close" i], [role="button"][aria-label*="close" i], button[title*="close" i], button[class*="close" i]'
        );
        if (explicit && isVisible(explicit)) return explicit;

        const modalRect = modalEl.getBoundingClientRect();
        const clickables = Array.from(modalEl.querySelectorAll('button, [role="button"]')).filter((el) => {
            if (!isVisible(el)) return false;
            const r = el.getBoundingClientRect();
            const inHeaderBand = r.top - modalRect.top < 110;
            const nearRightEdge = modalRect.right - r.right < 100;
            return inHeaderBand && nearRightEdge && r.width <= 72 && r.height <= 72;
        });

        return clickables[0] || null;
    }

    async function handleArticleRatingModal(modalEl) {
        if (config.ratingAccessChoice === 'close') {
            const closeBtn = findDialogCloseButton(modalEl);
            if (closeBtn) {
                setTelemetryMode('POPUP', '正在直接关闭评分弹窗...');
                simulateNativeClick(closeBtn);
                return true;
            }
        }

        const minS = Math.min(4, Math.max(1, Number(config.ratingMinStars) || 2));
        const maxS = Math.min(4, Math.max(minS, Number(config.ratingMaxStars) || 4));
        const targetStars = randomIntBetween(minS, maxS);
        const starIdx = Math.min(Math.max(targetStars - 1, 0), 3);
        const wantTeacher = config.ratingAccessChoice === 'teacher';

        const starNames = ['Not for me!', 'Just ok', 'Good', 'Excellent!'];
        const targetStarLabelText = starNames[starIdx];
        const sourceCn = wantTeacher ? '老师布置' : '自己挑选';

        setTelemetryMode('POPUP', `文章评分：${targetStars} 星 + ${sourceCn}`);
        setStatus(`正在处理文章评分弹窗：选择 ${targetStars} 星（${targetStarLabelText}）及「${sourceCn}」...`);

        let starPicked = false;
        const starRadios = Array.from(modalEl.querySelectorAll('input[type="radio"]')).filter((r) => {
            if (r.id === 'rating-empty') return false;
            if (r.id === 'question-radio-1' || r.id === 'question-radio-2') return false;
            if (r.name && /question/i.test(r.name)) return false;
            if (r.getAttribute('value') === '') return false;
            const lbl = r.id ? modalEl.querySelector(`label[for="${CSS.escape(r.id)}"]`) : r.closest('label');
            const txt = ((lbl && lbl.innerText) || r.getAttribute('aria-label') || '').toLowerCase();
            if (txt.includes('selected it myself') || txt.includes('teacher assigned')) return false;
            return true;
        });

        const chosenStarInput =
            starRadios.find((r) => String(r.value) === String(targetStars)) ||
            starRadios.find((r) => {
                const lbl = r.id ? modalEl.querySelector(`label[for="${CSS.escape(r.id)}"]`) : null;
                const aria = (r.getAttribute('aria-label') || (lbl && lbl.innerText) || '').trim().toLowerCase();
                return aria === targetStarLabelText.toLowerCase();
            }) ||
            starRadios[starIdx];

        if (chosenStarInput) {
            activateMuiRadioInput(chosenStarInput, modalEl);
            starPicked = true;
        } else {
            const starLabel = Array.from(modalEl.querySelectorAll('label')).find(
                (l) => (l.innerText || l.getAttribute('aria-label') || '').trim().toLowerCase() === targetStarLabelText.toLowerCase()
            );
            if (starLabel) {
                simulateNativeClick(starLabel);
                if (starLabel.htmlFor) {
                    const linked = document.getElementById(starLabel.htmlFor);
                    if (linked) activateMuiRadioInput(linked, modalEl);
                }
                starPicked = true;
            }
        }

        await sleep(randomIntBetween(240, 420));

        let accessPicked = false;
        const exactRadioId = wantTeacher ? 'question-radio-2' : 'question-radio-1';
        const exactAccessInput =
            modalEl.querySelector(`#${exactRadioId}`) || document.getElementById(exactRadioId);

        if (exactAccessInput) {
            activateMuiRadioInput(exactAccessInput, modalEl);
            accessPicked = true;
        } else {
            const matchRegex = wantTeacher ? /teacher\s+assigned/i : /selected\s+(it\s+)?myself/i;
            const accessLabel = Array.from(modalEl.querySelectorAll('label, [role="radio"]')).find((el) =>
                matchRegex.test((el.innerText || el.getAttribute('aria-label') || '').trim())
            );
            if (accessLabel) {
                const innerInput =
                    accessLabel.querySelector('input[type="radio"]') ||
                    (accessLabel.htmlFor && document.getElementById(accessLabel.htmlFor));
                if (innerInput) {
                    activateMuiRadioInput(innerInput, modalEl);
                } else {
                    simulateNativeClick(accessLabel);
                }
                accessPicked = true;
            }
        }

        let submitBtn = null;
        for (let attempt = 0; attempt < 8; attempt++) {
            await sleep(200);
            const candidate =
                modalEl.querySelector('#feedbackSubmit') ||
                document.getElementById('feedbackSubmit') ||
                Array.from(modalEl.querySelectorAll('button, [role="button"]')).find((b) =>
                    /^submit$/i.test((b.innerText || b.getAttribute('aria-label') || '').trim())
                );
            if (candidate && !isButtonDisabled(candidate)) {
                submitBtn = candidate;
                break;
            }
        }

        if (submitBtn) {
            simulateNativeClick(submitBtn);
            setStatus(`文章评分已自动提交（${targetStars} 星，${sourceCn}）。`);
            return true;
        }

        const closeBtn = findDialogCloseButton(modalEl);
        if (closeBtn) {
            simulateNativeClick(closeBtn);
            setStatus(`评分提交按钮未解锁（星级=${starPicked}, 来源=${accessPicked}），已通过关闭按钮跳过。`);
            return true;
        }

        return false;
    }

    async function handleKeyWordsModal(modalEl) {
        setTelemetryMode('POPUP', '正在跳过词汇提示框...');
        setStatus('检测到课前词汇弹窗 (Key Words)，正在自动关闭...');
        await sleep(randomIntBetween(180, 340));

        const closeBtn = findDialogCloseButton(modalEl);
        if (closeBtn) {
            simulateNativeClick(closeBtn);
            await sleep(250);
        }

        if (isVisible(modalEl)) {
            const escInit = { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true };
            modalEl.dispatchEvent(new KeyboardEvent('keydown', escInit));
            document.dispatchEvent(new KeyboardEvent('keydown', escInit));
        }

        setStatus('已自动跳过课前词汇弹窗。');
        return true;
    }

    function findModalConfirmButton(modalEl) {
        const exactInfoBtn =
            (modalEl && modalEl.querySelector && modalEl.querySelector('#infoDialogBtn')) ||
            document.getElementById('infoDialogBtn');
        if (exactInfoBtn && isVisible(exactInfoBtn) && !isButtonDisabled(exactInfoBtn)) {
            return exactInfoBtn;
        }

        if (!modalEl) return null;
        const buttons = Array.from(
            modalEl.querySelectorAll('button, [role="button"], input[type="button"], input[type="submit"]')
        ).filter((b) => isVisible(b) && !isButtonDisabled(b));

        const exactConfirm = buttons.find((b) => {
            const label = (b.innerText || b.value || b.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ');
            return /^(ok|okay|got\s+it|continue|done|yes|confirm|close|next)$/i.test(label);
        });
        if (exactConfirm) return exactConfirm;

        const looseConfirm = buttons.find((b) => {
            const label = (b.innerText || b.value || b.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ');
            if (/cancel|back|no/i.test(label)) return false;
            return /\b(ok|okay|got\s+it|continue|done|confirm)\b/i.test(label);
        });
        if (looseConfirm) return looseConfirm;

        if (buttons.length === 1) {
            return buttons[0];
        }

        return findDialogCloseButton(modalEl);
    }

    async function handleSubmissionAckModal(modalEl) {
        const confirmBtn = findModalConfirmButton(modalEl);
        const btnLabel = (
            (confirmBtn && (confirmBtn.innerText || confirmBtn.value || confirmBtn.getAttribute('aria-label'))) ||
            'OK'
        )
            .trim()
            .replace(/\s+/g, ' ') || 'OK';

        setTelemetryMode('POPUP', `正在确认提交提示框 (${btnLabel})...`);
        setStatus(`检测到提交确认弹窗（Thank you for submitting your work），正在自动点击「${btnLabel}」...`);
        await sleep(randomIntBetween(180, 340));

        if (confirmBtn) {
            simulateNativeClick(confirmBtn);
            await sleep(180);
            if (isVisible(modalEl) && typeof confirmBtn.click === 'function') {
                try {
                    confirmBtn.click();
                } catch (_) {}
            }
        }

        if (isVisible(modalEl)) {
            const enterInit = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
            const escInit = { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true };
            (confirmBtn || modalEl).dispatchEvent(new KeyboardEvent('keydown', enterInit));
            modalEl.dispatchEvent(new KeyboardEvent('keydown', escInit));
            document.dispatchEvent(new KeyboardEvent('keydown', escInit));
        }

        // 保持当前已提交签名但刷新宽限时间戳，同时立即放行下一拍过渡检查以自动点击底层已切换为 Next 的 #feedbackActivityFormBtn
        if (lastSolvedSignature) {
            lastSolvedAt = Date.now();
            stagnantRetryTick = 0;
        }
        lastGuardCheckAt = 0;
        nextScanAt = Math.min(nextScanAt || Infinity, Date.now() + 450);
        setStatus(`已自动点击提交确认弹窗「${btnLabel}」按钮。`);
        return true;
    }

    async function checkAndHandlePopups(allowManualSingle = false) {
        if (watchdogState.pausedByWatchdog) return false;
        if (!allowManualSingle && (!autoEnabled || !config.autoTransitions)) return false;
        if (!isLessonPage() || isHandlingPopup) return false;
        if (Date.now() - lastPopupActionAt < 950) return false;

        const modals = findActiveModals();
        for (const modal of modals) {
            const text = (modal.innerText || modal.textContent || '').trim();
            const isOfficialInfoDialog =
                modal.id === 'infoDialogContainerMain' ||
                Boolean(modal.closest && modal.closest('#infoDialogContainerMain')) ||
                Boolean(
                    modal.querySelector &&
                        (modal.querySelector('#infoDialogBtn') || modal.querySelector('#infoDcontent'))
                );
            if (!text && !isOfficialInfoDialog) continue;

            const titleText = (
                (modal.querySelector('#dialogTitleText') || document.getElementById('dialogTitleText'))?.innerText || ''
            ).trim();

            const isRatingModal =
                /article\s+rating/i.test(titleText) ||
                /article\s+rating/i.test(text) ||
                Boolean(modal.querySelector('#feedbackSubmit')) ||
                /on a scale of 1-4 stars/i.test(text);

            const isVocabModal =
                /take a look at some of the key words/i.test(text) || /key words in today's story/i.test(text);

            const isExplicitSubmitAck =
                isOfficialInfoDialog ||
                /thank\s+you\s+for\s+submitting/i.test(text) ||
                /submitting\s+your\s+work/i.test(text) ||
                /your\s+(work|response|answer)\s+has\s+been\s+(submitted|saved|recorded)/i.test(text) ||
                /submission\s+(complete|received|successful)/i.test(text);

            const hasFormControls = Boolean(
                modal.querySelector('input:not([type="button"]):not([type="submit"]), textarea, select, iframe, [role="radio"], [role="checkbox"]')
            );
            const confirmBtnCandidate = !isRatingModal && !isVocabModal ? findModalConfirmButton(modal) : null;
            const confirmBtnText = (
                (confirmBtnCandidate &&
                    (confirmBtnCandidate.innerText ||
                        confirmBtnCandidate.value ||
                        confirmBtnCandidate.getAttribute('aria-label'))) ||
                ''
            )
                .trim()
                .replace(/\s+/g, ' ');

            const isGenericAckModal =
                !isRatingModal &&
                !isVocabModal &&
                !hasFormControls &&
                text.length <= 420 &&
                Boolean(confirmBtnCandidate) &&
                /^(ok|okay|got\s+it|continue|done|close|yes)$/i.test(confirmBtnText);

            const isSubmitAckModal = !isRatingModal && !isVocabModal && (isExplicitSubmitAck || isGenericAckModal);

            if (isRatingModal || isVocabModal || isSubmitAckModal) {
                if (autoEnabled) {
                    const popupTypeTag = isRatingModal ? 'rating' : isVocabModal ? 'keywords' : 'submit_ack';
                    const modalKey = `${getCurrentLessonKey()}::${location.pathname.toLowerCase()}::popup_${popupTypeTag}`;
                    const modalLabel = isRatingModal
                        ? '文章评分弹窗'
                        : isVocabModal
                          ? '课前词汇弹窗'
                          : '提交确认弹窗 (OK)';
                    if (recordWatchdogGuardAttempt(modalKey, modalLabel, false)) {
                        return true;
                    }
                }

                isHandlingPopup = true;
                lastPopupActionAt = Date.now();
                try {
                    if (isRatingModal) {
                        await handleArticleRatingModal(modal);
                        clearSolvedSignatureState();
                    } else if (isVocabModal) {
                        await handleKeyWordsModal(modal);
                        clearSolvedSignatureState();
                    } else {
                        await handleSubmissionAckModal(modal);
                    }
                    await sleep(380);
                    return true;
                } catch (err) {
                    setStatus('弹窗处理异常：' + err.message);
                    return false;
                } finally {
                    isHandlingPopup = false;
                    if (!isRunning) {
                        refreshIdleOrScanTelemetry();
                    }
                }
            }
        }
        return false;
    }

    // =========================================================================
    // 2. 多页阅读 ("Dig Deeper") 与题目 DOM 提取
    // =========================================================================

    function inspectReadingPagination(readingPane) {
        if (!readingPane) {
            return { currentPage: 1, totalPages: 1, isDigDeeper: false, advanceBtn: null };
        }

        const paneText = readingPane.innerText || '';
        const isDigDeeper = /\bdig\s+deeper\b/i.test(paneText.slice(0, 450));

        let currentPage = isDigDeeper ? 2 : 1;
        let totalPages = isDigDeeper ? 2 : 1;

        const amountNode = readingPane.querySelector('[aria-label*="Amount of Pages is" i]');
        if (amountNode) {
            const m = (amountNode.getAttribute('aria-label') || '').match(/Amount of Pages is\s*(\d+)/i);
            if (m) totalPages = Math.max(totalPages, Number(m[1]));
        }

        const curMatch = paneText.match(/current page is\s*(\d+)/i);
        if (curMatch) {
            currentPage = Number(curMatch[1]);
        } else {
            const pageBtns = Array.from(
                readingPane.querySelectorAll('button[aria-label*="page" i], [role="button"][aria-label*="page" i]')
            );
            pageBtns.forEach((b) => {
                const aria = (b.getAttribute('aria-label') || '').trim();
                if (/previous|next/i.test(aria)) return;
                const numMatch = aria.match(/(\d+)/);
                if (numMatch) {
                    const n = Number(numMatch[1]);
                    totalPages = Math.max(totalPages, n);
                    if (/^page\s+\d+$/i.test(aria) || b.getAttribute('aria-current') === 'true' || b.getAttribute('aria-current') === 'page') {
                        currentPage = n;
                    }
                }
            });
        }

        const readingButtons = Array.from(readingPane.querySelectorAll('button, [role="button"]')).filter(
            (b) => isVisible(b) && !isButtonDisabled(b)
        );

        const nextPageArrowBtn =
            readingButtons.find((b) => /^next\s+page$/i.test((b.getAttribute('aria-label') || '').trim())) ||
            readingButtons.find((b) =>
                new RegExp(`^go\\s+to\\s+page\\s+${currentPage + 1}$`, 'i').test((b.getAttribute('aria-label') || '').trim())
            ) ||
            null;

        const primaryNextBtn =
            readingButtons.find((b) => (b.innerText || '').trim().toUpperCase() === 'NEXT') ||
            readingButtons.find((b) => /^next$/i.test((b.getAttribute('aria-label') || '').trim())) ||
            null;

        const advanceBtn =
            currentPage < totalPages && nextPageArrowBtn
                ? nextPageArrowBtn
                : primaryNextBtn || nextPageArrowBtn;

        return {
            currentPage,
            totalPages,
            isDigDeeper,
            advanceBtn
        };
    }

    function extractReadingContext() {
        const titleEl = document.querySelector('#lessonTitle');
        const readingPane = getReadingPane();
        const title = titleEl ? titleEl.innerText.trim() : document.title;
        const pagination = inspectReadingPagination(readingPane);

        let currentCaptions = [];
        let currentBodyText = '';

        if (readingPane) {
            readingPane.querySelectorAll('img[alt]').forEach((img) => {
                const alt = (img.getAttribute('alt') || '').trim();
                if (alt.length > 15) {
                    currentCaptions.push('[Image Caption]: ' + alt);
                }
            });
            const contentBox = document.getElementById('start-reading') || readingPane;
            currentBodyText = contentBox.innerText
                .replace(/This content is not available until you complete this step/gi, '')
                .trim();
        }

        const lessonKey = getCurrentLessonKey();
        if (!lessonArticleCache.has(lessonKey)) {
            lessonArticleCache.set(lessonKey, {
                captions: new Set(),
                pages: new Map()
            });
        }
        const cacheEntry = lessonArticleCache.get(lessonKey);

        currentCaptions.forEach((c) => cacheEntry.captions.add(c));
        if (currentBodyText.length > 80) {
            const pageLabel = pagination.isDigDeeper
                ? `Page ${pagination.currentPage} (Dig Deeper)`
                : `Page ${pagination.currentPage}`;
            cacheEntry.pages.set(pagination.currentPage, `[${pageLabel}]\n${currentBodyText}`);
        }

        let mergedArticle = currentBodyText;
        if (cacheEntry.pages.size > 1) {
            const sortedKeys = Array.from(cacheEntry.pages.keys()).sort((a, b) => a - b);
            mergedArticle = sortedKeys.map((k) => cacheEntry.pages.get(k)).join('\n\n---\n\n');
        } else if (cacheEntry.pages.size === 1) {
            mergedArticle = Array.from(cacheEntry.pages.values())[0];
        }

        const mergedCaptions = Array.from(cacheEntry.captions).join('\n');

        return {
            title,
            captions: mergedCaptions,
            article: mergedArticle,
            currentPageText: currentBodyText,
            pagination
        };
    }

    function getActiveTodoContainer() {
        const panel = document.querySelector('#instructional_panel');
        if (!panel) return null;
        return (
            panel.querySelector('[role="tabpanel"]:not([hidden])') ||
            panel.querySelector('[id^="mui-p-"][id$="-P-1"]') ||
            panel
        );
    }

    function extractQuizOptions(container) {
        if (!container) return { options: [], disabledCount: 0 };
        const rawRadios = Array.from(container.querySelectorAll('input[type="radio"], [role="radio"]'));
        const seenElements = new Set();
        const seenTargets = new Set();
        const options = [];
        let disabledCount = 0;

        rawRadios.forEach((el) => {
            if (seenElements.has(el)) return;
            seenElements.add(el);

            const isDisabled =
                el.disabled ||
                el.getAttribute('aria-disabled') === 'true' ||
                el.classList.contains('Mui-disabled');
            if (isDisabled) {
                disabledCount++;
                return;
            }

            let clickTarget = null;
            let labelText = '';

            if (el.id) {
                const forLabel = container.querySelector(`label[for="${CSS.escape(el.id)}"]`);
                if (forLabel) {
                    clickTarget = forLabel;
                    labelText = (forLabel.innerText || '').trim();
                }
            }

            if (!clickTarget) {
                const candidateAncestors = [
                    el.closest('label'),
                    el.closest('[class*="FormControlLabel"]'),
                    el.closest('li'),
                    el.parentElement
                ].filter(Boolean);

                for (const anc of candidateAncestors) {
                    const countInside = anc.querySelectorAll('input[type="radio"], [role="radio"]').length;
                    if (countInside === 1) {
                        clickTarget = anc;
                        labelText = (anc.innerText || '').trim();
                        if (labelText) break;
                    }
                }
            }

            if (!labelText) {
                labelText = (
                    el.innerText ||
                    el.getAttribute('aria-label') ||
                    (el.getAttribute('aria-labelledby') &&
                        document.getElementById(el.getAttribute('aria-labelledby'))?.innerText) ||
                    ''
                ).trim();
            }

            if (!labelText && el.nextElementSibling) {
                const sib = el.nextElementSibling;
                if (
                    sib.querySelectorAll('input[type="radio"], [role="radio"]').length === 0 &&
                    (sib.innerText || '').trim()
                ) {
                    labelText = sib.innerText.trim();
                    if (!clickTarget) clickTarget = sib;
                }
            }

            if (!clickTarget) {
                clickTarget = el;
            }

            if (!labelText || seenTargets.has(clickTarget)) return;
            seenTargets.add(clickTarget);

            options.push({
                index: options.length,
                text: labelText.replace(/\s+/g, ' '),
                inputEl: el,
                clickTarget
            });
        });

        if (options.length === 0) {
            const cardCandidates = Array.from(
                container.querySelectorAll('button, [role="button"], [role="option"], li')
            ).filter((el) => {
                if (!isVisible(el)) return false;
                const txt = (el.innerText || '').trim();
                if (!/^[A-D][\.\)\s]\s+\S+/i.test(txt)) return false;
                if (isButtonDisabled(el)) {
                    disabledCount++;
                    return false;
                }
                return true;
            });

            cardCandidates.forEach((card) => {
                options.push({
                    index: options.length,
                    text: card.innerText.trim().replace(/\s+/g, ' '),
                    inputEl: card,
                    clickTarget: card
                });
            });
        }

        return { options, disabledCount };
    }

    function findTinyMCEEditor(container) {
        const root = container || document;
        const iframes = Array.from(
            root.querySelectorAll('iframe[id^="tiny-react_"], iframe.tox-edit-area__iframe')
        );
        for (const iframe of iframes) {
            if (!isVisible(iframe)) continue;
            const toxWrap = iframe.closest('.tox-tinymce');
            if (toxWrap && !isVisible(toxWrap)) continue;
            return iframe;
        }
        return null;
    }

    function inspectActionButtons(container) {
        if (!container) {
            return {
                submitBtn: null,
                nextQuestionBtn: null,
                nextBtn: null,
                tryAgainBtn: null,
                stretchBtn: null,
                anyActionBtn: null
            };
        }

        const explicitSubmit = container.querySelector('#before-reading-poll-submit-button');
        const feedbackFormBtn = container.querySelector('#feedbackActivityFormBtn');
        const buttons = Array.from(container.querySelectorAll('button, [role="button"], a[role="button"]')).filter((b) =>
            isVisible(b)
        );

        let submitBtn = explicitSubmit && isVisible(explicitSubmit) && !isButtonDisabled(explicitSubmit) ? explicitSubmit : null;
        let nextQuestionBtn = null;
        let nextBtn = null;
        let tryAgainBtn = null;
        let stretchBtn = null;
        let anyActionBtn = null;

        if (feedbackFormBtn && isVisible(feedbackFormBtn) && !isButtonDisabled(feedbackFormBtn)) {
            const fbTxt = (feedbackFormBtn.innerText || feedbackFormBtn.textContent || '')
                .trim()
                .replace(/\s+/g, ' ')
                .toLowerCase();
            if (fbTxt === 'submit' || fbTxt.includes('submit')) {
                submitBtn = submitBtn || feedbackFormBtn;
            } else if (fbTxt === 'next' || fbTxt === 'continue' || fbTxt === 'finish' || fbTxt.startsWith('next ')) {
                nextBtn = feedbackFormBtn;
            }
        }

        for (const btn of buttons) {
            if (isButtonDisabled(btn)) continue;
            if (btn.closest('#accordion')) continue;
            const txt = (btn.innerText || btn.textContent || btn.getAttribute('aria-label') || '')
                .trim()
                .replace(/\s+/g, ' ')
                .toLowerCase();
            if (!txt || txt === 'extras' || txt === 'writing tips' || txt.includes('voice recognition')) continue;

            if (!anyActionBtn) {
                anyActionBtn = btn;
            }

            if (!stretchBtn && txt.includes('go to stretch activity')) {
                stretchBtn = btn;
            } else if (!nextQuestionBtn && (txt === 'next question' || txt.includes('next question'))) {
                nextQuestionBtn = btn;
            } else if (
                !tryAgainBtn &&
                (txt === 'try again' ||
                    txt.includes('try again') ||
                    txt === 'retry' ||
                    txt.includes('try question') ||
                    txt.includes('another try'))
            ) {
                tryAgainBtn = btn;
            } else if (!submitBtn && (txt === 'submit' || txt.includes('submit'))) {
                submitBtn = btn;
            } else if (
                !nextBtn &&
                (txt === 'next' || txt === 'continue' || txt === 'finish' || txt === 'view results' || txt.startsWith('next '))
            ) {
                nextBtn = btn;
            }
        }

        return { submitBtn, nextQuestionBtn, nextBtn, tryAgainBtn, stretchBtn, anyActionBtn };
    }

    function selectReactOption(option) {
        if (!option) return false;
        const target = option.clickTarget || option.inputEl;
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });

        simulateNativeClick(target);

        if (option.inputEl && option.inputEl.tagName === 'INPUT') {
            activateMuiRadioInput(option.inputEl);
        } else if (option.inputEl && option.inputEl !== target) {
            simulateNativeClick(option.inputEl);
        }

        if (option.clickTarget && option.clickTarget.style) {
            option.clickTarget.style.outline = '2px solid #0071E3';
            option.clickTarget.style.borderRadius = '6px';
        }
        return true;
    }

    function fillTinyMCEText(iframe, plainText) {
        if (!iframe || !plainText) return false;

        let filledViaApi = false;
        try {
            const pageWin = unsafeWindow || window;
            if (pageWin.tinymce) {
                const editorId = iframe.id.replace(/_ifr$/, '');
                const ed =
                    (typeof pageWin.tinymce.get === 'function' && pageWin.tinymce.get(editorId)) ||
                    pageWin.tinymce.activeEditor ||
                    (Array.isArray(pageWin.tinymce.editors) && pageWin.tinymce.editors[0]);
                if (ed) {
                    ed.focus();
                    const escaped = plainText
                        .split(/\n+/)
                        .map((line) => '<p>' + line.trim() + '</p>')
                        .join('');
                    ed.setContent(escaped);
                    ed.save();
                    ed.fire('input');
                    ed.fire('change');
                    ed.fire('keyup');
                    ed.setDirty(true);
                    filledViaApi = true;
                }
            }
        } catch (err) {
            console.warn('[A3K-AI] TinyMCE API fallback:', err);
        }

        try {
            const doc = iframe.contentDocument || iframe.contentWindow?.document;
            const body = doc && (doc.getElementById('tinymce') || doc.body);
            if (body) {
                body.focus();
                if (!filledViaApi) {
                    const selection = doc.getSelection();
                    const range = doc.createRange();
                    range.selectNodeContents(body);
                    selection.removeAllRanges();
                    selection.addRange(range);

                    const ok = doc.execCommand('insertText', false, plainText);
                    if (!ok) {
                        body.innerHTML = plainText
                            .split(/\n+/)
                            .map((line) => '<p>' + line.trim() + '</p>')
                            .join('');
                    }
                }
                body.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: plainText }));
                body.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: '.' }));
                body.dispatchEvent(new Event('change', { bubbles: true }));
                body.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
                return true;
            }
        } catch (err) {
            console.error('[A3K-AI] TinyMCE iframe DOM fill error:', err);
        }
        return filledViaApi;
    }

    function inspectCurrentStep() {
        if (!isLessonPage()) {
            return { stepType: isMyLessonsPage() ? 'my_lessons_dashboard' : 'not_lesson' };
        }

        const lessonKey = getCurrentLessonKey();
        const plan = getOrInitLessonPlan(lessonKey);

        const path = location.pathname.toLowerCase();
        const container = getActiveTodoContainer();
        if (!container) {
            return { stepType: 'unknown', reason: '右侧答题面板尚未渲染完成' };
        }

        const reading = extractReadingContext();
        const { options, disabledCount } = extractQuizOptions(container);
        const editorIframe = findTinyMCEEditor(container);
        const actions = inspectActionButtons(container);
        if (
            !actions.submitBtn &&
            !actions.nextBtn &&
            !actions.nextQuestionBtn &&
            !actions.tryAgainBtn &&
            !path.includes('/read') &&
            !path.includes('stretch_read')
        ) {
            const fallbackPaneActions = inspectActionButtons(
                getReadingPane() || document.getElementById('primaryContent')
            );
            if (fallbackPaneActions.nextBtn) {
                actions.nextBtn = fallbackPaneActions.nextBtn;
            }
        }
        const panelText = container.innerText.trim();

        let stepType = 'unknown';

        const isLessonDoneBanner =
            !path.includes('stretch') &&
            (/\byou\s+are\s+done\s*!/i.test(panelText) || Boolean(actions.stretchBtn));

        const isNextQuestionCard = Boolean(actions.nextQuestionBtn);

        const isResultsTableSummary =
            /\bresults\s+table\b/i.test(panelText) ||
            (/\bactivity\s+score\b/i.test(panelText) && /\bfirst\s+try\b/i.test(panelText));

        const isReflectCompleted =
            path.includes('reflect') &&
            (Boolean(actions.nextBtn) || (/\b\d+\s+comments?\b/i.test(panelText) && !actions.submitBtn));

        const isRespondFeedbackRetryCard =
            path.includes('respond') &&
            options.length === 0 &&
            !editorIframe &&
            !isResultsTableSummary &&
            !isNextQuestionCard &&
            (Boolean(actions.tryAgainBtn) || (/question\s+\d+/i.test(panelText) && !actions.submitBtn && Boolean(actions.anyActionBtn)));

        if (isRespondFeedbackRetryCard && !actions.tryAgainBtn && actions.anyActionBtn) {
            actions.tryAgainBtn = actions.anyActionBtn;
        }

        if (isLessonDoneBanner) {
            stepType = 'lesson_done';
        } else if (isNextQuestionCard) {
            stepType = 'transition_next_question';
        } else if (isResultsTableSummary) {
            stepType = 'transition_results_table';
            if (!path.includes('stretch') && plan && !plan.tableVerified) {
                const report = verifyAndCalibrateWithResultsTable(plan, container, panelText);
                if (report) {
                    setStatus(report);
                }
            }
        } else if (isReflectCompleted) {
            stepType = 'transition_reflect_next';
        } else if (isRespondFeedbackRetryCard || (actions.tryAgainBtn && !actions.submitBtn)) {
            stepType = 'transition_try_again';
        } else if (actions.nextBtn && !actions.submitBtn) {
            stepType = 'transition_generic_next';
        } else if (/\bsubmitted\s+on\s+\d+/i.test(panelText) && !actions.submitBtn) {
            stepType = 'unknown';
        } else if (options.length > 0 && editorIframe) {
            stepType = 'poll_with_essay';
        } else if (options.length >= 2 && !editorIframe) {
            const isPoll =
                options.length === 2 &&
                disabledCount === 0 &&
                /agree/i.test(options[0].text) &&
                /disagree/i.test(options[1].text);
            stepType = isPoll ? 'poll_only' : 'multiple_choice';
        } else if (editorIframe && options.length === 0) {
            stepType = 'essay_only';
        } else if (
            path.includes('/read') ||
            path.includes('stretch_read') ||
            (path.includes('stretch') && options.length === 0 && !editorIframe)
        ) {
            stepType = 'reading_only';
        }

        const readingPageKey =
            stepType === 'reading_only'
                ? `p${reading.pagination.currentPage}of${reading.pagination.totalPages}:dd=${reading.pagination.isDigDeeper}:${reading.currentPageText.slice(0, 220)}`
                : '';

        const retryTag =
            stepType === 'multiple_choice' && plan
                ? `1st=${plan.firstTrySubmittedNums.join(',')}|2nd=${(plan.secondTrySubmittedNums || []).join(',')}`
                : '';

        const signature = [
            location.pathname,
            stepType,
            readingPageKey,
            retryTag,
            `dis=${disabledCount}`,
            panelText.slice(0, 260),
            options.map((o) => o.text).join('|')
        ].join('::');

        const snapshot = {
            stepType,
            path,
            reading,
            panelText,
            options,
            disabledCount,
            editorIframe,
            actions,
            container,
            signature
        };

        if (stepType !== 'unknown') {
            syncWatchdogForArticleAndStep(snapshot);
        }

        return snapshot;
    }

    function isTransitionStepType(stepType) {
        return (
            stepType === 'lesson_done' ||
            stepType === 'transition_next_question' ||
            stepType === 'transition_results_table' ||
            stepType === 'transition_reflect_next' ||
            stepType === 'transition_try_again' ||
            stepType === 'transition_generic_next'
        );
    }

    // =========================================================================
    // 3. 过渡跳转执行器、多页阅读器与首答/二答控分求解器
    // =========================================================================

    function setAutoButtonVisual(enabled) {
        const autoBtn = document.getElementById('a3k-btn-auto');
        if (!autoBtn) return;
        if (enabled) {
            autoBtn.textContent = '自动运行：开启';
            autoBtn.classList.add('a3k-auto-active');
        } else {
            autoBtn.textContent = '自动运行：关闭';
            autoBtn.classList.remove('a3k-auto-active');
        }
    }

    function describeTransitionStep(snap) {
        if (!snap) return '未知过渡页';
        switch (snap.stepType) {
            case 'lesson_done':
                return '完课跳转阶段';
            case 'transition_next_question':
                return '选择题 -> 下一题 (NEXT QUESTION)';
            case 'transition_results_table':
                return '成绩汇总表 -> 下一步 (NEXT)';
            case 'transition_reflect_next':
                return '读后反思 -> 下一步 (NEXT)';
            case 'transition_try_again':
                return '错题反馈 -> 再试一次 (Try Again)';
            case 'transition_generic_next':
                return `下一步按钮 (${location.pathname})`;
            default:
                return snap.stepType;
        }
    }

    async function executeTransitionStep(snap, manualSingle = false) {
        if (watchdogState.pausedByWatchdog) return true;
        if (!manualSingle && (!autoEnabled || !config.autoTransitions)) return false;
        if (!manualSingle && snap.signature === lastTransitionSig && Date.now() - lastTransitionAt < 2500) {
            return true;
        }

        const runToken = autoRunGeneration;
        const lessonKey = getCurrentLessonKey();
        const plan = getOrInitLessonPlan(lessonKey);

        if (snap.stepType === 'lesson_done') {
            if (handledDoneLessonKey === lessonKey && config.finishAction === 'stay') {
                return true;
            }

            handledDoneLessonKey = lessonKey;
            lastTransitionSig = snap.signature;
            lastTransitionAt = Date.now();

            commitArticleStatsOnce(lessonKey, getCurrentLid());

            if (!autoEnabled && !manualSingle) {
                return true;
            }

            if (config.finishAction === 'stretch' && snap.actions.stretchBtn) {
                setStatus('主课程 5 步已完成（统计已入账，本篇超时计数已重置），正在进入拓展练习...');
                if (autoEnabled) {
                    await waitWithCountdown(randomIntBetween(1600, 2800), '准备进入拓展练习...', 'WAIT');
                    if (!autoEnabled || runToken !== autoRunGeneration) return true;
                }
                simulateNativeClick(snap.actions.stretchBtn);
                clearSolvedSignatureState();
                return true;
            }

            if (config.finishAction === 'my_lessons') {
                setStatus('本篇已完成（成绩表数据已入账，超时计数已重置），正在前往 /my_lessons 挑选下一篇...');
                if (autoEnabled) {
                    await waitWithCountdown(randomIntBetween(2000, 3400), '完课跳转至课程列表...', 'QUEUE');
                    if (!autoEnabled || runToken !== autoRunGeneration) return true;
                }
                navigateToMyLessonsPage();
                return true;
            }

            setPersistedAutoState(false);

            if (config.finishAction === 'stay') {
                setTelemetryMode('DONE', '本篇课程已完成（停留在当前页）');
                setStatus('课程全部完成（You are done!）。统计数据已保存且超时计数已清零，自动运行已停止。');
                return true;
            }

            setStatus('写作环节已完成（You are done!）。统计数据已保存，正在返回站点首页...');
            await waitWithCountdown(randomIntBetween(1500, 2400), '完课返回站点首页...', 'WAIT');
            navigateToHomePage();
            return true;
        }

        if (autoEnabled) {
            const wdKey = buildWatchdogStepKey(snap);
            const wdLabel = describeTransitionStep(snap);
            if (recordWatchdogGuardAttempt(wdKey, wdLabel, false)) {
                return true;
            }
        }

        const retrySuffix =
            autoEnabled && watchdogState.guardCount > 0
                ? ` [守护重试 ${watchdogState.guardCount}/${config.maxGuardRetries}]`
                : '';

        if (snap.stepType === 'transition_next_question' && snap.actions.nextQuestionBtn) {
            lastTransitionSig = snap.signature;
            lastTransitionAt = Date.now();

            if (plan && !snap.path.includes('stretch')) {
                const { qNum } = parseQuestionProgress(snap.panelText);
                const targetQ = plan.lastActiveQNum || qNum;

                const earned2Pts = /earned\s+2\s+points/i.test(snap.panelText);
                const earned1Pt = /earned\s+1\s+points?/i.test(snap.panelText);
                const earned0Pt = /earned\s+0\s+points?/i.test(snap.panelText);
                const hasErrorCue = /\b(oops|not\s+quite|incorrect|sorry|wrong)\b/i.test(snap.panelText);

                if (plan.firstTryOutcomes[targetQ] === undefined) {
                    plan.firstTryOutcomes[targetQ] = earned2Pts || (!earned1Pt && !earned0Pt && !hasErrorCue);
                } else if (plan.firstTryOutcomes[targetQ] === false) {
                    if (!plan.secondTryOutcomes) plan.secondTryOutcomes = {};
                    if (plan.secondTryOutcomes[targetQ] === undefined) {
                        if (earned1Pt || earned2Pts) {
                            plan.secondTryOutcomes[targetQ] = true;
                        } else if (earned0Pt || hasErrorCue) {
                            plan.secondTryOutcomes[targetQ] = false;
                        } else {
                            plan.secondTryOutcomes[targetQ] = !(plan.secondTryWrongQuestionNums || []).includes(targetQ);
                        }
                    }
                }

                if (!plan.firstTrySubmittedNums.includes(targetQ)) {
                    plan.firstTrySubmittedNums.push(targetQ);
                }
                saveAllLessonPlans();
            }

            setStatus(`本题已结算，正在点击「下一题 (NEXT QUESTION)」...${retrySuffix}`);
            if (autoEnabled) {
                await waitWithCountdown(randomIntBetween(1100, 2100), `跳转下一题${retrySuffix}`, 'WAIT');
                if (!autoEnabled || runToken !== autoRunGeneration) return true;
            }
            snap.actions.nextQuestionBtn.scrollIntoView({ behavior: 'smooth', block: 'center' });
            await sleep(150);
            simulateNativeClick(snap.actions.nextQuestionBtn);
            clearSolvedSignatureState();
            return true;
        }

        if (snap.stepType === 'transition_results_table') {
            lastTransitionSig = snap.signature;
            lastTransitionAt = Date.now();

            setTelemetryMode('WAIT', `正在核验成绩汇总表...${retrySuffix}`);
            await scrollRightPanelToBottom(snap.actions.nextBtn || snap.container);

            const freshContainer = getActiveTodoContainer() || snap.container;
            const freshText = (freshContainer && freshContainer.innerText.trim()) || snap.panelText;

            let verificationReport = '';
            if (plan && !snap.path.includes('stretch')) {
                verificationReport = verifyAndCalibrateWithResultsTable(plan, freshContainer, freshText);
            }

            setStatus(
                (verificationReport ? verificationReport + '\n' : '') +
                    `成绩表核验完毕，正在点击「下一步 (NEXT)」...${retrySuffix}`
            );

            const freshNext = inspectActionButtons(freshContainer).nextBtn || snap.actions.nextBtn;
            if (freshNext) {
                if (autoEnabled) {
                    await waitWithCountdown(randomIntBetween(1200, 2200), `成绩表跳转下一步${retrySuffix}`, 'WAIT');
                    if (!autoEnabled || runToken !== autoRunGeneration) return true;
                }
                freshNext.scrollIntoView({ behavior: 'smooth', block: 'center' });
                await sleep(200);
                simulateNativeClick(freshNext);
                clearSolvedSignatureState();
            }
            return true;
        }

        if (snap.stepType === 'transition_reflect_next') {
            lastTransitionSig = snap.signature;
            lastTransitionAt = Date.now();
            setStatus(`读后反思已提交，正在下滑点击「下一步 (NEXT)」...${retrySuffix}`);
            setTelemetryMode('WAIT', `读后反思跳转下一步...${retrySuffix}`);
            await scrollRightPanelToBottom(snap.actions.nextBtn || snap.container);

            const freshContainer = getActiveTodoContainer() || snap.container;
            const freshNext = inspectActionButtons(freshContainer).nextBtn || snap.actions.nextBtn;
            if (freshNext) {
                if (autoEnabled) {
                    await waitWithCountdown(randomIntBetween(1200, 2300), `进入写作环节${retrySuffix}`, 'WAIT');
                    if (!autoEnabled || runToken !== autoRunGeneration) return true;
                }
                freshNext.scrollIntoView({ behavior: 'smooth', block: 'center' });
                await sleep(200);
                simulateNativeClick(freshNext);
                clearSolvedSignatureState();
            }
            return true;
        }

        if (snap.stepType === 'transition_try_again' && snap.actions.tryAgainBtn) {
            lastTransitionSig = snap.signature;
            lastTransitionAt = Date.now();

            if (plan) {
                const { qNum } = parseQuestionProgress(snap.panelText);
                const targetQ = plan.lastActiveQNum || qNum;
                if (!plan.firstTrySubmittedNums.includes(targetQ)) {
                    plan.firstTrySubmittedNums.push(targetQ);
                }
                plan.firstTryOutcomes[targetQ] = false;
                saveAllLessonPlans();
            }

            setStatus(`首次作答错题反馈已确认，正在点击「再试一次 (Try Again)」...${retrySuffix}`);
            if (autoEnabled) {
                await waitWithCountdown(randomIntBetween(1200, 2200), `点击再试一次${retrySuffix}`, 'WAIT');
                if (!autoEnabled || runToken !== autoRunGeneration) return true;
            }
            snap.actions.tryAgainBtn.scrollIntoView({ behavior: 'smooth', block: 'center' });
            await sleep(150);
            simulateNativeClick(snap.actions.tryAgainBtn);
            clearSolvedSignatureState();
            return true;
        }

        if (snap.stepType === 'transition_generic_next' && snap.actions.nextBtn) {
            lastTransitionSig = snap.signature;
            lastTransitionAt = Date.now();
            setStatus(`正在点击「下一步 (NEXT)」推进流程...${retrySuffix}`);
            await scrollRightPanelToBottom(snap.actions.nextBtn);
            if (autoEnabled) {
                await waitWithCountdown(randomIntBetween(1200, 2100), `点击下一步${retrySuffix}`, 'WAIT');
                if (!autoEnabled || runToken !== autoRunGeneration) return true;
            }
            simulateNativeClick(snap.actions.nextBtn);
            clearSolvedSignatureState();
            return true;
        }

        return false;
    }

    async function executeReadingStep(initialSnap, triggeredByAuto = true) {
        let currentSnap = initialSnap;
        const runToken = autoRunGeneration;

        for (let pageGuard = 0; pageGuard < 4; pageGuard++) {
            if (watchdogState.pausedByWatchdog) return;
            if (triggeredByAuto && (!autoEnabled || runToken !== autoRunGeneration)) return;

            if (autoEnabled && config.autoTransitions) {
                const handledPopup = await checkAndHandlePopups(false);
                if (handledPopup) {
                    await sleep(350);
                }
            }

            if (!isLessonPage()) return;
            currentSnap = inspectCurrentStep();
            if (currentSnap.stepType !== 'reading_only') return;

            const pg = currentSnap.reading.pagination;
            const pageTag = pg.isDigDeeper
                ? `拓展页 Dig Deeper (第 ${pg.currentPage}/${pg.totalPages} 页)`
                : `文章正文 (第 ${pg.currentPage}/${pg.totalPages} 页)`;

            const readWdKey = buildWatchdogStepKey(currentSnap);
            const isRepeatReadAdvance = watchdogState.activeStepKey === readWdKey && watchdogState.stepInitialAttemptDone;

            if (!isRepeatReadAdvance) {
                setStatus(`正在阅读${pageTag}：拟人变速滚动并缓存全文...`);

                const readingPane = getReadingPane();
                const scrollBoxes = getScrollableTargets(readingPane);
                const steps = pg.isDigDeeper ? randomIntBetween(4, 6) : randomIntBetween(5, 8);

                for (let i = 1; i <= steps; i++) {
                    if (triggeredByAuto && (!autoEnabled || runToken !== autoRunGeneration)) return;
                    const jitterPct = i === steps ? 1.0 : Math.min(0.98, (i / steps) * (0.92 + Math.random() * 0.16));
                    for (const box of scrollBoxes) {
                        box.scrollTo({ top: Math.floor(box.scrollHeight * jitterPct), behavior: 'smooth' });
                    }
                    const stepPauseMs = randomIntBetween(720, 1750);
                    await waitWithCountdown(stepPauseMs, `阅读${pageTag} (${i}/${steps})`, 'READ');
                }
            }

            const refreshedReading = extractReadingContext();

            if (!autoEnabled || (!config.autoSubmit && !config.autoTransitions)) {
                markStepSolvedSignature(currentSnap.signature);
                setStatus(`${pageTag}已滑到底部并缓存全文。[自动运行已关闭：未自动点击下一步]`);
                return;
            }

            const advanceBtn =
                refreshedReading.pagination.advanceBtn ||
                currentSnap.actions.nextBtn ||
                inspectActionButtons(document.querySelector('#primaryContent')).nextBtn;

            if (advanceBtn) {
                if (recordWatchdogGuardAttempt(readWdKey, `阅读翻页 (${pageTag})`, false)) {
                    return;
                }

                if (!isRepeatReadAdvance) {
                    const wordCount = (refreshedReading.currentPageText || '').split(/\s+/).length;
                    const lengthFactor = Math.min(1.22, Math.max(0.85, wordCount / 380));
                    const baseReadWait = humanizedDelayMs(config.readMinSec, config.readMaxSec, lengthFactor);
                    const waitMs =
                        pg.currentPage > 1 || pg.isDigDeeper
                            ? Math.max(2800, Math.round(baseReadWait * (0.42 + Math.random() * 0.2)))
                            : baseReadWait;

                    setStatus(`${pageTag}阅读完成，随机停留 ${(waitMs / 1000).toFixed(1)} 秒后进入下一步...`);
                    await waitWithCountdown(waitMs, `阅读停留 (${pageTag})`, 'WAIT');
                } else {
                    const retryTag = `[守护重试 ${watchdogState.guardCount}/${config.maxGuardRetries}]`;
                    setStatus(`${pageTag}尚未跳转，正在重试点击下一步 ${retryTag}...`);
                    await waitWithCountdown(randomIntBetween(1300, 2200), `重试阅读翻页 ${retryTag}`, 'WAIT');
                }

                if (!autoEnabled || runToken !== autoRunGeneration) return;

                advanceBtn.scrollIntoView({ behavior: 'smooth', block: 'center' });
                await sleep(randomIntBetween(220, 420));
                simulateNativeClick(advanceBtn);

                await sleep(1050);
                const afterClickSnap = inspectCurrentStep();
                if (
                    afterClickSnap.stepType === 'reading_only' &&
                    afterClickSnap.signature !== currentSnap.signature
                ) {
                    clearSolvedSignatureState();
                    continue;
                }
                if (
                    afterClickSnap.stepType === 'reading_only' &&
                    afterClickSnap.signature === currentSnap.signature
                ) {
                    clearSolvedSignatureState();
                    return;
                }
                markStepSolvedSignature(currentSnap.signature);
                return;
            } else {
                markStepSolvedSignature(currentSnap.signature, 1900);
                setStatus(`${pageTag}已滚动到底部，未找到下一步按钮。`);
                return;
            }
        }
    }

    function callLLM(systemPrompt, userPrompt) {
        return new Promise((resolve, reject) => {
            const endpoint = config.apiBase.trim().replace(/\/+$/, '') + '/chat/completions';

            GM_xmlhttpRequest({
                method: 'POST',
                url: endpoint,
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: 'Bearer ' + config.apiKey.trim()
                },
                data: JSON.stringify({
                    model: config.model.trim(),
                    temperature: 0.2,
                    response_format: { type: 'json_object' },
                    messages: [
                        { role: 'system', content: systemPrompt },
                        { role: 'user', content: userPrompt }
                    ]
                }),
                timeout: 45000,
                onload: (res) => {
                    if (res.status < 200 || res.status >= 300) {
                        reject(new Error('HTTP ' + res.status + ': ' + res.responseText.slice(0, 300)));
                        return;
                    }
                    try {
                        const data = JSON.parse(res.responseText);
                        const rawContent = data.choices?.[0]?.message?.content || '';
                        const cleaned = rawContent
                            .replace(/^```json\s*/i, '')
                            .replace(/```\s*$/i, '')
                            .trim();
                        resolve(JSON.parse(cleaned));
                    } catch (e) {
                        reject(new Error('解析模型返回的 JSON 失败：' + e.message));
                    }
                },
                onerror: (err) => reject(new Error('请求大模型接口网络错误：' + JSON.stringify(err))),
                ontimeout: () => reject(new Error('请求大模型接口超时 (45 秒)'))
            });
        });
    }

    /**
     * 极简纯答案提示词（不要求也不允许输出任何原因或解析）
     */
    function buildPrompts(snapshot) {
        const schemaLines = ['{'];
        const extraDirectives = [];

        if (snapshot.stepType === 'multiple_choice') {
            schemaLines.push('  "choice_index": number, // 0-based index of the TRUE CORRECT answer in AVAILABLE_OPTIONS');
            schemaLines.push('  "distractor_index": number // 0-based index of a plausible WRONG option (must differ from choice_index)');
        } else if (snapshot.stepType === 'poll_only') {
            schemaLines.push('  "choice_index": number // 0-based index of the chosen option in AVAILABLE_OPTIONS');
        } else if (snapshot.stepType === 'essay_only') {
            schemaLines.push('  "written_response": string // answer text to enter into the response editor');
            extraDirectives.push('Strictly obey this writing level directive for written_response:', buildWritingStyleDirective());
            extraDirectives.push('Write 1 well-structured paragraph (5 to 7 sentences citing facts from the article, under 900 characters).');
        } else {
            schemaLines.push('  "choice_index": number or null, // 0-based index of the chosen option in AVAILABLE_OPTIONS, or null if none');
            schemaLines.push('  "written_response": string // concise poll response text (2 to 4 sentences, under 450 characters)');
            extraDirectives.push('Strictly obey this writing level directive for written_response:', buildWritingStyleDirective());
        }
        schemaLines.push('}');

        const systemPrompt = [
            'You are an accurate Achieve3000 reading comprehension and writing solver.',
            'Cross-check against READING_ARTICLE (including any Dig Deeper section and IMAGE_CAPTIONS).',
            'Output ONLY a single valid JSON object matching the exact schema below.',
            'Do NOT output any explanation, reasoning, analysis, or extra keys.',
            'JSON schema:',
            ...schemaLines,
            ...extraDirectives
        ].join('\n');

        const optionLines = snapshot.options
            .map((o) => `[${o.index}] ${o.text}`)
            .join('\n');

        const userPrompt = [
            `STEP_TYPE: ${snapshot.stepType}`,
            `LESSON_TITLE: ${snapshot.reading.title}`,
            snapshot.reading.captions ? `IMAGE_CAPTIONS:\n${snapshot.reading.captions}` : '',
            snapshot.reading.article
                ? `READING_ARTICLE:\n${snapshot.reading.article}`
                : '(Article locked during Before-Reading Poll)',
            `TASK_PANEL_CONTENT:\n${snapshot.panelText}`,
            optionLines ? `AVAILABLE_OPTIONS:\n${optionLines}` : 'AVAILABLE_OPTIONS: None'
        ]
            .filter(Boolean)
            .join('\n\n');

        return { systemPrompt, userPrompt };
    }

    const STEP_NAME_CN = {
        poll_with_essay: '投票与简答',
        poll_only: '观点投票',
        essay_only: '总结写作',
        multiple_choice: '阅读选择题',
        reading_only: '文章阅读'
    };

    async function solveCurrentStep(triggeredByAuto = false) {
        if (isRunning || isHandlingPopup) return;
        if (triggeredByAuto && (!autoEnabled || watchdogState.pausedByWatchdog)) return;

        if (!ensureCurrentConfigValidOrPopup(triggeredByAuto ? '自动运行已中止' : '无法执行当前步骤')) {
            return;
        }

        const runToken = autoRunGeneration;

        if (isMyLessonsPage()) {
            await handleMyLessonsAutoQueue(!triggeredByAuto);
            return;
        }

        if (!isLessonPage()) return;

        const handledPopup = await checkAndHandlePopups(!triggeredByAuto);
        if (handledPopup) return;

        const snap = inspectCurrentStep();

        if (snap.stepType === 'not_lesson') {
            return;
        }

        if (snap.stepType === 'unknown') {
            if (triggeredByAuto && autoEnabled) {
                unknownRenderStreak += 1;
                if (unknownRenderStreak >= 2) {
                    const unrenderedKey = buildWatchdogStepKey(snap);
                    if (
                        recordWatchdogGuardAttempt(
                            unrenderedKey,
                            `页面控件未渲染 (${location.pathname})`,
                            true
                        )
                    ) {
                        return;
                    }
                    setStatus(
                        `页面答题控件长时间未渲染，巡检守护等待中 [守护超时 ${watchdogState.guardCount}/${config.maxGuardRetries}]...`
                    );
                } else {
                    setStatus('正在等待页面答题控件渲染完成...（当前路径：' + location.pathname + '）');
                }
            } else if (!triggeredByAuto) {
                setStatus('正在等待页面答题控件渲染完成...（当前路径：' + location.pathname + '）');
            }
            return;
        }

        if (isTransitionStepType(snap.stepType)) {
            if (triggeredByAuto && (!autoEnabled || !config.autoTransitions)) return;
            isRunning = true;
            try {
                await executeTransitionStep(snap, !triggeredByAuto);
            } finally {
                isRunning = false;
                refreshIdleOrScanTelemetry();
            }
            return;
        }

        if (triggeredByAuto && snap.signature === lastSolvedSignature) {
            if (!config.autoSubmit) {
                return;
            }
            if (lastSolvedAt > 0 && Date.now() - lastSolvedAt < 1800) {
                return;
            }

            // 提交后经过一轮巡检仍停留在同一状态：先复查是否刚弹出确认框，再计入看门狗超时并尝试温和补点
            if (config.autoTransitions) {
                const latePopupHandled = await checkAndHandlePopups(false);
                if (latePopupHandled) return;
            }

            stagnantRetryTick += 1;
            const stepLabelCn = STEP_NAME_CN[snap.stepType] || snap.stepType;
            const stagnantKey = `${buildWatchdogStepKey(snap)}::post_submit`;
            if (recordWatchdogGuardAttempt(stagnantKey, `${stepLabelCn}提交后页面未跳转`, true)) {
                return;
            }

            const freshContainer = getActiveTodoContainer() || snap.container;
            const freshActions = inspectActionButtons(freshContainer);
            const paneFallbackNext =
                !freshActions.nextBtn && !freshActions.submitBtn
                    ? inspectActionButtons(getReadingPane() || document.getElementById('primaryContent')).nextBtn
                    : null;
            const retryNextBtn =
                freshActions.nextQuestionBtn || freshActions.tryAgainBtn || freshActions.nextBtn || paneFallbackNext;

            if (retryNextBtn && config.autoTransitions) {
                retryNextBtn.scrollIntoView({ behavior: 'smooth', block: 'center' });
                simulateNativeClick(retryNextBtn);
                setStatus(
                    `[${stepLabelCn}] 检测到页面停留，已自动补点下一步按钮 [守护超时 ${watchdogState.guardCount}/${config.maxGuardRetries}]...`
                );
                return;
            }

            if (freshActions.submitBtn && stagnantRetryTick % 2 === 0) {
                freshActions.submitBtn.scrollIntoView({ behavior: 'smooth', block: 'center' });
                simulateNativeClick(freshActions.submitBtn);
                setStatus(
                    `[${stepLabelCn}] 提交后页面未跳转，已重新触发提交点击 [守护超时 ${watchdogState.guardCount}/${config.maxGuardRetries}]...`
                );
                return;
            }

            setStatus(
                `[${stepLabelCn}] 提交后页面尚未推进，巡检守护监控中 [守护超时 ${watchdogState.guardCount}/${config.maxGuardRetries}]...`
            );
            return;
        }

        isRunning = true;
        try {
            if (snap.stepType === 'reading_only') {
                await executeReadingStep(snap, triggeredByAuto);
                return;
            }

            const lessonKey = getCurrentLessonKey();

            // 选择题求解器（首答与二答双正确率预排控制 + 本地真答案缓存）
            if (snap.stepType === 'multiple_choice') {
                const { qNum, qTotal } = parseQuestionProgress(snap.panelText);
                const plan = getOrInitLessonPlan(lessonKey, qTotal);
                plan.lastActiveQNum = qNum;
                if (!Array.isArray(plan.secondTrySubmittedNums)) {
                    plan.secondTrySubmittedNums = [];
                }
                if (!plan.secondTryOutcomes) {
                    plan.secondTryOutcomes = {};
                }

                const isSecondTry =
                    plan.firstTrySubmittedNums.includes(qNum) ||
                    snap.disabledCount > 0 ||
                    snap.options.length < 4;

                let cached = plan.cachedAnswers[qNum] || null;
                let matchedTrueOption = findCachedCorrectOption(snap.options, cached);

                if (!matchedTrueOption) {
                    setTelemetryMode('LLM', `请求模型 ${config.model} (第 ${qNum}/${plan.qTotal} 题)...`);
                    setStatus(`正在请求 ${config.model} 求解第 ${qNum}/${plan.qTotal} 道选择题...`);

                    const { systemPrompt, userPrompt } = buildPrompts(snap);
                    const result = await callLLM(systemPrompt, userPrompt);

                    if (triggeredByAuto && (!autoEnabled || runToken !== autoRunGeneration)) return;

                    const trueIdx =
                        typeof result.choice_index === 'number' && snap.options[result.choice_index]
                            ? result.choice_index
                            : 0;
                    matchedTrueOption = snap.options[trueIdx];

                    const distractorOpt =
                        typeof result.distractor_index === 'number' &&
                        result.distractor_index !== trueIdx &&
                        snap.options[result.distractor_index]
                            ? snap.options[result.distractor_index]
                            : null;

                    cached = {
                        radioId: matchedTrueOption.inputEl?.id || '',
                        fullText: matchedTrueOption.text,
                        cleanText: stripOptionPrefix(matchedTrueOption.text),
                        distractorCleanText: distractorOpt ? stripOptionPrefix(distractorOpt.text) : ''
                    };
                    plan.cachedAnswers[qNum] = cached;
                    saveAllLessonPlans();
                }

                let optionToClick = matchedTrueOption;
                let statusHeader = '';

                if (isSecondTry) {
                    const scheduledSecondMiss =
                        Array.isArray(plan.secondTryWrongQuestionNums) &&
                        plan.secondTryWrongQuestionNums.includes(qNum);

                    if (scheduledSecondMiss) {
                        const wrongCandidates = snap.options.filter((o) => o !== matchedTrueOption);
                        const chosenSecondWrong =
                            wrongCandidates.length > 0
                                ? wrongCandidates[Math.floor(Math.random() * wrongCandidates.length)]
                                : matchedTrueOption;
                        optionToClick = chosenSecondWrong;
                        statusHeader = `[第 ${qNum} 题 · 二次作答 | 计划故意留错] 已选干扰项 [${optionToClick.index}]（真答案 [${matchedTrueOption.index}] 未选）`;
                    } else {
                        optionToClick = matchedTrueOption;
                        statusHeader = `[第 ${qNum} 题 · 二次作答 | 读取本地缓存] 已选真答案 [${optionToClick.index}]：${optionToClick.text}`;
                    }
                } else {
                    const scheduledFirstMiss = plan.wrongQuestionNums.includes(qNum);
                    if (scheduledFirstMiss) {
                        const wrongCandidates = snap.options.filter((o) => o !== matchedTrueOption);
                        let chosenWrong = null;
                        if (cached.distractorCleanText) {
                            chosenWrong = wrongCandidates.find(
                                (o) =>
                                    stripOptionPrefix(o.text).toLowerCase() ===
                                    cached.distractorCleanText.toLowerCase()
                            );
                        }
                        if (!chosenWrong && wrongCandidates.length > 0) {
                            chosenWrong = wrongCandidates[Math.floor(Math.random() * wrongCandidates.length)];
                        }
                        optionToClick = chosenWrong || matchedTrueOption;
                        statusHeader = `[第 ${qNum} 题 · 首次作答 | 计划控分做错] 已选错项 [${optionToClick.index}]（真答案 [${matchedTrueOption.index}] 已缓存）`;
                    } else {
                        optionToClick = matchedTrueOption;
                        statusHeader = `[第 ${qNum} 题 · 首次作答 | 计划答对] 已选 [${optionToClick.index}]：${optionToClick.text}`;
                    }
                }

                selectReactOption(optionToClick);
                markStepSolvedSignature(snap.signature);

                const preActions = inspectActionButtons(snap.container);
                if (preActions.submitBtn) {
                    preActions.submitBtn.addEventListener(
                        'click',
                        () => {
                            if (!isSecondTry) {
                                if (!plan.firstTrySubmittedNums.includes(qNum)) {
                                    plan.firstTrySubmittedNums.push(qNum);
                                }
                            } else {
                                if (!plan.secondTrySubmittedNums.includes(qNum)) {
                                    plan.secondTrySubmittedNums.push(qNum);
                                }
                                if (plan.secondTryWrongQuestionNums.includes(qNum)) {
                                    plan.secondTryOutcomes[qNum] = false;
                                }
                            }
                            saveAllLessonPlans();
                        },
                        { once: true }
                    );
                }

                if (autoEnabled && config.autoSubmit) {
                    setStatus(statusHeader);
                    const qLenFactor = Math.min(1.2, Math.max(0.85, snap.panelText.length / 420));
                    let waitMs = humanizedDelayMs(config.mcMinSec, config.mcMaxSec, qLenFactor);
                    if (isSecondTry) {
                        waitMs = Math.max(2500, Math.round(waitMs * (0.55 + Math.random() * 0.2)));
                    }

                    await waitWithCountdown(
                        waitMs,
                        isSecondTry ? `第 ${qNum} 题二答提交等待` : `第 ${qNum} 题选择题提交等待`,
                        'WAIT'
                    );

                    if (!autoEnabled || runToken !== autoRunGeneration) {
                        setStatus(statusHeader + '\n[自动运行已关闭：已取消自动提交]');
                        return;
                    }

                    const freshContainer = getActiveTodoContainer() || snap.container;
                    await scrollRightPanelToBottom(freshContainer);
                    const targetSubmit = inspectActionButtons(freshContainer).submitBtn;

                    if (targetSubmit && !isButtonDisabled(targetSubmit)) {
                        if (!isSecondTry) {
                            if (!plan.firstTrySubmittedNums.includes(qNum)) {
                                plan.firstTrySubmittedNums.push(qNum);
                            }
                        } else {
                            if (!plan.secondTrySubmittedNums.includes(qNum)) {
                                plan.secondTrySubmittedNums.push(qNum);
                            }
                            if (plan.secondTryWrongQuestionNums.includes(qNum)) {
                                plan.secondTryOutcomes[qNum] = false;
                            }
                        }
                        saveAllLessonPlans();

                        targetSubmit.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        await sleep(randomIntBetween(220, 400));
                        simulateNativeClick(targetSubmit);
                        markStepSolvedSignature(snap.signature);
                        setStatus(statusHeader + '\n[已自动提交]');
                    } else {
                        markStepSolvedSignature(snap.signature, 1900);
                        setStatus(statusHeader + '\n[提交按钮未启用或未找到，将在下轮巡检计入超时守护]');
                    }
                } else {
                    setStatus(
                        statusHeader +
                            (autoEnabled
                                ? '\n[设置中已关闭自动点击提交]'
                                : '\n[自动运行处于关闭状态：已完成选项勾选，未自动提交]')
                    );
                }
                return;
            }

            // 投票与主观写作环节 (READY / REFLECT / WRITE)
            const stepLabelCn = STEP_NAME_CN[snap.stepType] || snap.stepType;
            setTelemetryMode('LLM', `正在请求 ${config.model} (${stepLabelCn})...`);
            setStatus(`正在请求 ${config.model} 生成「${stepLabelCn}」答案...`);

            const { systemPrompt, userPrompt } = buildPrompts(snap);
            const result = await callLLM(systemPrompt, userPrompt);

            if (triggeredByAuto && (!autoEnabled || runToken !== autoRunGeneration)) return;

            let actionSummary = [];

            if (typeof result.choice_index === 'number' && snap.options[result.choice_index]) {
                const chosen = snap.options[result.choice_index];
                selectReactOption(chosen);
                actionSummary.push(`已选观点 [${result.choice_index}]：${chosen.text}`);
            }

            const hasEssay = Boolean(result.written_response && snap.editorIframe);
            if (hasEssay) {
                await sleep(randomIntBetween(300, 520));
                fillTinyMCEText(snap.editorIframe, result.written_response.trim());
                const modeTag = (config.customWritingPrompt || '').trim()
                    ? '自定义提示词'
                    : `蓝思值 ${config.lexileScore}L`;
                actionSummary.push(`已填入写作内容（${result.written_response.length} 字符，${modeTag}）`);
            }

            markStepSolvedSignature(snap.signature);
            const detail = actionSummary.join(' | ') || '模型返回了空答案。';

            if (autoEnabled && config.autoSubmit) {
                setStatus(detail);
                let waitMs;
                let waitLabel;
                if (hasEssay || snap.stepType === 'essay_only' || snap.stepType === 'poll_with_essay') {
                    const charLen = (result.written_response || '').length;
                    const lenFactor = Math.min(1.25, Math.max(0.85, charLen / 350));
                    waitMs = humanizedDelayMs(config.essayMinSec, config.essayMaxSec, lenFactor);
                    waitLabel = '简答/写作提交等待';
                } else {
                    waitMs = humanizedDelayMs(config.mcMinSec, config.mcMaxSec, 1.0);
                    waitLabel = '投票提交等待';
                }

                await waitWithCountdown(waitMs, waitLabel, 'WAIT');

                if (!autoEnabled || runToken !== autoRunGeneration) {
                    setStatus(detail + '\n[自动运行已关闭：已取消自动提交]');
                    return;
                }

                const freshContainer = getActiveTodoContainer() || snap.container;
                await scrollRightPanelToBottom(freshContainer);
                const targetSubmit = inspectActionButtons(freshContainer).submitBtn;

                if (targetSubmit && !isButtonDisabled(targetSubmit)) {
                    targetSubmit.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    await sleep(randomIntBetween(220, 420));
                    simulateNativeClick(targetSubmit);
                    markStepSolvedSignature(snap.signature);
                    setStatus(detail + '\n[已自动提交]');
                } else {
                    markStepSolvedSignature(snap.signature, 1900);
                    setStatus(detail + '\n[提交按钮未启用或未找到，将在下轮巡检计入超时守护]');
                }
            } else {
                setStatus(
                    detail +
                        (autoEnabled
                            ? '\n[设置中已关闭自动点击提交]'
                            : '\n[自动运行处于关闭状态：已填入答案，未自动提交]')
                );
            }
        } catch (err) {
            setStatus('运行出错：' + err.message);
        } finally {
            isRunning = false;
            refreshIdleOrScanTelemetry();
        }
    }

    function refreshIdleOrScanTelemetry() {
        renderAccuracyRangeBanner();
        renderWatchdogStrip();
        if (watchdogState.pausedByWatchdog) {
            setTelemetryMode(
                'TIMEOUT',
                `超时已暂停（已刷新 ${watchdogState.reloadCount}/${config.maxReloadRetries} 次）`
            );
            return;
        }
        if (isMyLessonsPage()) {
            setTelemetryMode(
                autoEnabled ? 'QUEUE' : 'HOME',
                autoEnabled ? '正在课程列表检索 5 步课程...' : '自动运行已关闭 · 点击开启可自动连刷'
            );
        } else if (!isLessonPage()) {
            setTelemetryMode('HOME', '当前非做题页 · 请进入课程或 /my_lessons');
        } else if (autoEnabled) {
            nextScanAt = Date.now() + SCAN_INTERVAL_MS;
            setTelemetryMode('SCAN', '正在自动监控题目与流程跳转');
        } else {
            setTelemetryMode('IDLE', '自动运行已关闭（所有自动处理已停用）');
        }
    }

    // =========================================================================
    // 4. APPLE 浅色极简界面 (含常驻“门户首页 -> coldday.net”按钮)
    // =========================================================================

    let statusBox = null;
    let headerBadge = null;
    let timerLabelEl = null;
    let timerClockEl = null;
    let timerFillEl = null;
    let skipWaitBtn = null;
    let statsLessonsEl = null;
    let statsAcc1El = null;
    let statsImperfect2El = null;
    let statsAcc2El = null;
    let wdGuardCounterEl = null;
    let wdReloadCounterEl = null;
    let acc1RangeDisplayEl = null;
    let acc2RangeDisplayEl = null;
    let accPlanDisplayEl = null;

    function setStatus(msg) {
        if (statusBox) {
            statusBox.textContent = msg;
        }
        console.log(`[${PROJECT_NAME} v${PROJECT_VERSION}]`, msg);
    }

    function renderStatsStrip() {
        if (!statsLessonsEl || !statsAcc1El || !statsImperfect2El || !statsAcc2El) return;
        statsLessonsEl.textContent = `${stats.lessonsCompleted} 篇`;
        statsImperfect2El.textContent = `${stats.secondTryImperfectLessons || 0} 篇`;

        if (stats.lessonAccuracies.length > 0) {
            const sum1 = stats.lessonAccuracies.reduce((a, b) => a + b, 0);
            const avg1 = (sum1 / stats.lessonAccuracies.length).toFixed(1);
            const last1 = stats.lessonAccuracies[stats.lessonAccuracies.length - 1];
            statsAcc1El.textContent = `${avg1}% (上篇 ${last1}%)`;
        } else {
            statsAcc1El.textContent = `--%`;
        }

        if (stats.secondTryAccuracies && stats.secondTryAccuracies.length > 0) {
            const sum2 = stats.secondTryAccuracies.reduce((a, b) => a + b, 0);
            const avg2 = (sum2 / stats.secondTryAccuracies.length).toFixed(1);
            const last2 = stats.secondTryAccuracies[stats.secondTryAccuracies.length - 1];
            statsAcc2El.textContent = `${avg2}% (上篇 ${last2}%)`;
        } else {
            statsAcc2El.textContent = `--%`;
        }
    }

    function renderWatchdogStrip() {
        if (!wdGuardCounterEl || !wdReloadCounterEl) return;
        const maxG = Math.max(1, Number(config.maxGuardRetries) || 10);
        const maxR = Math.max(1, Number(config.maxReloadRetries) || 3);
        const curG = Math.min(maxG, watchdogState.guardCount || 0);
        const curR = Math.min(maxR, watchdogState.reloadCount || 0);

        wdGuardCounterEl.textContent = `${curG} / ${maxG}`;
        wdReloadCounterEl.textContent = `${curR} / ${maxR}`;

        if (watchdogState.pausedByWatchdog || curG >= maxG) {
            wdGuardCounterEl.style.color = '#D70015';
        } else if (curG > 0) {
            wdGuardCounterEl.style.color = '#B25000';
        } else {
            wdGuardCounterEl.style.color = '#1D1D1F';
        }

        if (watchdogState.pausedByWatchdog || curR >= maxR) {
            wdReloadCounterEl.style.color = '#D70015';
        } else if (curR > 0) {
            wdReloadCounterEl.style.color = '#B25000';
        } else {
            wdReloadCounterEl.style.color = '#1D1D1F';
        }
    }

    function renderAccuracyRangeBanner() {
        if (!acc1RangeDisplayEl || !acc2RangeDisplayEl || !accPlanDisplayEl) return;
        acc1RangeDisplayEl.textContent = `${config.accMinPct}% ~ ${config.accMaxPct}%`;
        acc2RangeDisplayEl.textContent = `${config.acc2MinPct}% ~ ${config.acc2MaxPct}%`;

        if (isLessonPage()) {
            const plan = lessonPlansStore[getCurrentLessonKey()];
            if (plan) {
                if (plan.tableVerified) {
                    const t1 = plan.officialResultsPct ?? plan.plannedPct;
                    const t2 = plan.officialSecondResultsPct ?? plan.plannedSecondPct;
                    accPlanDisplayEl.textContent = `成绩表已核验 -> 首答: ${t1}% (计划 ${plan.plannedPct}%) | 二答: ${t2}%`;
                    accPlanDisplayEl.style.color = '#1E7E34';
                    return;
                }

                const miss1 =
                    plan.wrongQuestionNums.length > 0
                        ? `错第 ${plan.wrongQuestionNums.join(',')} 题`
                        : '全部答对';
                const miss2 =
                    plan.secondTryWrongQuestionNums && plan.secondTryWrongQuestionNums.length > 0
                        ? `错第 ${plan.secondTryWrongQuestionNums.join(',')} 题`
                        : '全部答对';
                accPlanDisplayEl.textContent = `本篇计划 -> 首答: ${plan.plannedPct}% (${miss1}) | 二答: ${plan.plannedSecondPct}% (${miss2})`;
                accPlanDisplayEl.style.color = '#0071E3';
                return;
            }
        }
        accPlanDisplayEl.textContent = '每篇课前自动预排，并在成绩表自动核验真实性';
        accPlanDisplayEl.style.color = '#6E6E73';
    }

    function renderTelemetry() {
        if (!headerBadge || !timerLabelEl || !timerClockEl || !timerFillEl || !skipWaitBtn) return;

        if (watchdogState.pausedByWatchdog) {
            timerState.mode = 'TIMEOUT';
        } else if (!isLessonPage() && !isMyLessonsPage() && timerState.mode !== 'HOME') {
            timerState.mode = 'HOME';
        } else if (isLessonPage() && timerState.mode === 'HOME') {
            timerState.mode = autoEnabled ? 'SCAN' : 'IDLE';
        }

        const now = Date.now();
        const mode = timerState.mode;

        const badgeThemes = {
            IDLE: { bg: '#F2F2F7', fg: '#515154', border: '#D2D2D7' },
            HOME: { bg: '#F2F2F7', fg: '#515154', border: '#D2D2D7' },
            QUEUE: { bg: '#E8F2FF', fg: '#0071E3', border: '#B6D7FF' },
            SCAN: { bg: '#E8F2FF', fg: '#0071E3', border: '#B6D7FF' },
            LLM: { bg: '#FFF4E5', fg: '#B25000', border: '#FFD599' },
            WAIT: { bg: '#EAF9EE', fg: '#1E7E34', border: '#B7E6C3' },
            READ: { bg: '#F2ECFF', fg: '#6E3BC9', border: '#D7C4FF' },
            POPUP: { bg: '#E8F2FF', fg: '#005BB5', border: '#B6D7FF' },
            DONE: { bg: '#EAF9EE', fg: '#1E7E34', border: '#B7E6C3' },
            TIMEOUT: { bg: '#FFEBEA', fg: '#D70015', border: '#FFBAB6' }
        };

        const theme = badgeThemes[mode] || badgeThemes.IDLE;
        headerBadge.style.background = theme.bg;
        headerBadge.style.color = theme.fg;
        headerBadge.style.borderColor = theme.border;

        if (mode === 'TIMEOUT') {
            headerBadge.textContent = '超时暂停';
            timerLabelEl.textContent =
                timerState.label ||
                `超时已暂停（已刷新 ${watchdogState.reloadCount}/${config.maxReloadRetries} 次）`;
            timerClockEl.textContent = '已暂停';
            timerClockEl.style.color = '#D70015';
            timerFillEl.style.width = '100%';
            timerFillEl.style.background = '#FF3B30';
            skipWaitBtn.style.display = 'none';
            return;
        }

        timerClockEl.style.color = '#1D1D1F';

        const modeNameCn = {
            WAIT: '等待',
            READ: '阅读',
            QUEUE: '队列'
        };

        if (mode === 'WAIT' || mode === 'READ' || (mode === 'QUEUE' && timerState.endTime > now)) {
            const total = Math.max(1, timerState.endTime - timerState.startTime);
            const remainMs = Math.max(0, timerState.endTime - now);
            const remainSec = (remainMs / 1000).toFixed(1);
            const pct = Math.min(100, Math.max(0, (remainMs / total) * 100));

            headerBadge.textContent = `${modeNameCn[mode] || '等待'} ${remainSec}s`;
            timerLabelEl.textContent = timerState.label;
            timerClockEl.textContent = `${remainSec}s`;
            timerFillEl.style.width = `${pct}%`;
            timerFillEl.style.background = mode === 'READ' ? '#5856D6' : '#0071E3';
            skipWaitBtn.style.display = timerState.skipResolver ? 'inline-block' : 'none';
        } else if (mode === 'LLM') {
            const elapsedSec = ((now - timerState.startTime) / 1000).toFixed(1);
            headerBadge.textContent = `模型思考 ${elapsedSec}s`;
            timerLabelEl.textContent = timerState.label;
            timerClockEl.textContent = `${elapsedSec}s`;
            timerFillEl.style.width = '100%';
            timerFillEl.style.background = '#FF9500';
            skipWaitBtn.style.display = 'none';
        } else if (mode === 'POPUP') {
            headerBadge.textContent = '弹窗处理';
            timerLabelEl.textContent = timerState.label;
            timerClockEl.textContent = '执行中';
            timerFillEl.style.width = '100%';
            timerFillEl.style.background = '#0071E3';
            skipWaitBtn.style.display = 'none';
        } else if (mode === 'QUEUE') {
            headerBadge.textContent = '队列检索';
            timerLabelEl.textContent = timerState.label || '正在检索 /my_lessons 课程列表...';
            timerClockEl.textContent = '运行中';
            timerFillEl.style.width = '100%';
            timerFillEl.style.background = '#0071E3';
            skipWaitBtn.style.display = 'none';
        } else if (mode === 'HOME') {
            headerBadge.textContent = isMyLessonsPage() ? '课程列表' : '就绪';
            timerLabelEl.textContent = isMyLessonsPage()
                ? '自动运行已关闭 · 点击开启自动连刷 5 步课程'
                : '请打开任意课程或进入 /my_lessons';
            timerClockEl.textContent = '--.-s';
            timerFillEl.style.width = '0%';
            skipWaitBtn.style.display = 'none';
        } else if (mode === 'DONE') {
            headerBadge.textContent = '已完成';
            timerLabelEl.textContent = timerState.label;
            timerClockEl.textContent = '0.0s';
            timerFillEl.style.width = '100%';
            timerFillEl.style.background = '#34C759';
            skipWaitBtn.style.display = 'none';
        } else if (autoEnabled) {
            const remainMs = Math.max(0, nextScanAt - now);
            const remainSec = (remainMs / 1000).toFixed(1);
            const pct = Math.min(100, Math.max(0, (remainMs / SCAN_INTERVAL_MS) * 100));

            headerBadge.textContent = `巡检 ${remainSec}s`;
            timerLabelEl.textContent = '距离下一次自动巡检';
            timerClockEl.textContent = `${remainSec}s`;
            timerFillEl.style.width = `${pct}%`;
            timerFillEl.style.background = '#0071E3';
            skipWaitBtn.style.display = 'none';
        } else {
            headerBadge.textContent = '待命';
            timerLabelEl.textContent = '自动运行已关闭（所有自动处理已停用）';
            timerClockEl.textContent = '--.-s';
            timerFillEl.style.width = '0%';
            skipWaitBtn.style.display = 'none';
        }
    }

    function injectAppleDesignStyles() {
        if (document.getElementById('a3k-apple-hig-styles')) return;
        const styleEl = document.createElement('style');
        styleEl.id = 'a3k-apple-hig-styles';
        styleEl.textContent = `
            #a3k-ai-assistant-panel,
            #a3k-ai-assistant-panel * {
                box-sizing: border-box;
                font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Helvetica Neue", "Microsoft YaHei", sans-serif;
            }
            #a3k-ai-assistant-panel {
                position: fixed;
                right: 20px;
                bottom: 20px;
                width: 438px;
                max-width: calc(100vw - 28px);
                z-index: 2147483646;
                background: rgba(255, 255, 255, 0.95);
                backdrop-filter: blur(22px) saturate(180%);
                -webkit-backdrop-filter: blur(22px) saturate(180%);
                color: #1D1D1F;
                border: 1px solid rgba(162, 170, 173, 0.45);
                border-radius: 16px;
                box-shadow: 0 16px 42px rgba(0, 0, 0, 0.12), 0 2px 10px rgba(0, 0, 0, 0.05);
                font-size: 13px;
                line-height: 1.5;
                overflow: hidden;
            }
            #a3k-ai-header {
                display: flex;
                justify-content: space-between;
                align-items: center;
                gap: 8px;
                padding: 11px 14px;
                background: rgba(245, 245, 247, 0.92);
                border-bottom: 1px solid rgba(162, 170, 173, 0.32);
                cursor: move;
                user-select: none;
            }
            .a3k-header-left {
                display: flex;
                align-items: center;
                gap: 7px;
                min-width: 0;
                flex: 1;
            }
            .a3k-ver-title {
                font-size: 13.5px;
                font-weight: 700;
                color: #000000;
                letter-spacing: -0.2px;
                white-space: nowrap;
            }
            .a3k-lts-pill {
                font-size: 10px;
                font-weight: 600;
                color: #515154;
                background: #E8E8ED;
                border: 1px solid rgba(162, 170, 173, 0.45);
                padding: 1px 5px;
                border-radius: 999px;
                white-space: nowrap;
            }
            #a3k-ai-badge {
                font-size: 11px;
                font-weight: 600;
                padding: 2px 8px;
                border-radius: 999px;
                border: 1px solid #D2D2D7;
                background: #F2F2F7;
                color: #515154;
                white-space: nowrap;
                font-variant-numeric: tabular-nums;
            }
            .a3k-header-right {
                display: flex;
                align-items: center;
                gap: 6px;
                flex-shrink: 0;
            }
            .a3k-top-btn {
                appearance: none;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                text-decoration: none;
                background: #FFFFFF;
                color: #1D1D1F;
                border: 1px solid rgba(162, 170, 173, 0.65);
                border-radius: 980px;
                padding: 4px 10px;
                font-size: 12px;
                font-weight: 500;
                line-height: 1.3;
                cursor: pointer;
                white-space: nowrap;
                transition: all 0.16s ease;
            }
            .a3k-top-btn:hover {
                background: #F2F2F7;
                border-color: #86868B;
                color: #000000;
            }
            .a3k-top-btn:active {
                background: #E5E5EA;
            }
            /* Portal Home Link Button -> https://www.coldday.net */
            .a3k-portal-btn {
                color: #0071E3;
                background: rgba(0, 113, 227, 0.06);
                border-color: rgba(0, 113, 227, 0.35);
                font-weight: 600;
            }
            .a3k-portal-btn:hover {
                background: rgba(0, 113, 227, 0.13);
                border-color: #0071E3;
                color: #005BB5;
            }
            /* Primary Action Button: AUTO (Apple Primary Palette) */
            #a3k-btn-auto {
                flex: 1.15;
                padding: 10px 14px;
                background: #000000;
                color: #FFFFFF;
                border: 1px solid #000000;
                border-radius: 10px;
                cursor: pointer;
                font-weight: 600;
                font-size: 13.5px;
                box-shadow: 0 2px 8px rgba(0, 0, 0, 0.14);
                transition: all 0.18s ease;
            }
            #a3k-btn-auto:hover {
                background: #1D1D1F;
            }
            #a3k-btn-auto.a3k-auto-active {
                background: #0071E3;
                border-color: #0071E3;
                color: #FFFFFF;
                box-shadow: 0 4px 12px rgba(0, 113, 227, 0.3);
            }
            #a3k-btn-auto.a3k-auto-active:hover {
                background: #0077ED;
            }
            /* Secondary Action Button: Solve Current Step (Apple Silver-Gray Secondary) */
            #a3k-btn-solve {
                flex: 0.95;
                padding: 10px 14px;
                background: #F2F2F7;
                color: #1D1D1F;
                border: 1px solid rgba(162, 170, 173, 0.65);
                border-radius: 10px;
                cursor: pointer;
                font-weight: 500;
                font-size: 13px;
                transition: all 0.18s ease;
            }
            #a3k-btn-solve:hover {
                background: #E8E8ED;
                border-color: #86868B;
            }
            #a3k-btn-solve:active {
                background: #DCDCE1;
            }
            /* Inputs & Selects inside Config */
            #a3k-ai-assistant-panel input[type="text"],
            #a3k-ai-assistant-panel input[type="password"],
            #a3k-ai-assistant-panel input[type="number"],
            #a3k-ai-assistant-panel select,
            #a3k-ai-assistant-panel textarea {
                background: #FFFFFF;
                color: #1D1D1F;
                border: 1px solid rgba(162, 170, 173, 0.72);
                border-radius: 8px;
                padding: 6px 9px;
                font-size: 12.5px;
                outline: none;
                transition: border-color 0.15s ease, box-shadow 0.15s ease;
            }
            #a3k-ai-assistant-panel input:focus,
            #a3k-ai-assistant-panel select:focus,
            #a3k-ai-assistant-panel textarea:focus {
                border-color: #0071E3;
                box-shadow: 0 0 0 3px rgba(0, 113, 227, 0.16);
            }
            #a3k-ai-assistant-panel input[type="checkbox"] {
                accent-color: #0071E3;
                width: 15px;
                height: 15px;
                cursor: pointer;
            }
            #a3k-ai-assistant-panel ::-webkit-scrollbar {
                width: 6px;
                height: 6px;
            }
            #a3k-ai-assistant-panel ::-webkit-scrollbar-track {
                background: transparent;
            }
            #a3k-ai-assistant-panel ::-webkit-scrollbar-thumb {
                background: rgba(162, 170, 173, 0.7);
                border-radius: 999px;
            }
            .a3k-mono-num {
                font-family: "SF Mono", Menlo, Consolas, monospace;
                font-variant-numeric: tabular-nums;
            }
        `;
        document.head.appendChild(styleEl);
    }

    function mountPanel() {
        if (document.getElementById('a3k-ai-assistant-panel')) return;
        injectAppleDesignStyles();

        const panel = document.createElement('div');
        panel.id = 'a3k-ai-assistant-panel';

        panel.innerHTML = `
            <!-- 顶栏：左侧版本号与状态，右侧常驻「门户首页 (coldday.net)」、「设置」、「收起」三个按钮 -->
            <div id="a3k-ai-header">
                <div class="a3k-header-left">
                    <span class="a3k-ver-title">v${PROJECT_VERSION}</span>
                    <span class="a3k-lts-pill">LTS</span>
                    <span id="a3k-ai-badge">待命</span>
                </div>
                <div class="a3k-header-right">
                    <button id="a3k-portal-home-btn" type="button" class="a3k-top-btn a3k-portal-btn" title="访问门户首页 https://www.coldday.net">门户首页</button>
                    <button id="a3k-ai-cfg-toggle" type="button" class="a3k-top-btn">设置</button>
                    <button id="a3k-ai-min-toggle" type="button" class="a3k-top-btn">收起</button>
                </div>
            </div>

            <!-- 常驻实时倒计时进度栏 -->
            <div id="a3k-ai-telemetry" style="padding:10px 16px;background:#FFFFFF;border-bottom:1px solid rgba(162,170,173,0.28);">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;gap:8px;">
                    <span id="a3k-timer-label" style="color:#6E6E73;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">自动运行已关闭（所有自动处理已停用）</span>
                    <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
                        <button id="a3k-btn-skip-wait" type="button" style="display:none;background:#F2F2F7;color:#0071E3;border:1px solid rgba(162,170,173,0.55);border-radius:980px;padding:2px 10px;font-size:11px;cursor:pointer;font-weight:600;">跳过等待</button>
                        <strong id="a3k-timer-clock" class="a3k-mono-num" style="font-size:12.5px;color:#1D1D1F;">--.-s</strong>
                    </div>
                </div>
                <div style="width:100%;height:5px;background:#E8E8ED;border-radius:999px;overflow:hidden;">
                    <div id="a3k-timer-fill" style="width:0%;height:100%;background:#0071E3;transition:width 0.12s linear;"></div>
                </div>
            </div>

            <!-- 常驻统计数据栏（带统计专属重置按钮） -->
            <div id="a3k-ai-stats-strip" style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding:10px 16px;background:#F5F5F7;border-bottom:1px solid rgba(162,170,173,0.28);font-size:12px;">
                <div style="flex:1;display:flex;flex-direction:column;gap:4px;min-width:0;">
                    <div style="display:flex;justify-content:space-between;align-items:center;">
                        <div>
                            <span style="color:#6E6E73;">已完成篇数：</span>
                            <strong id="a3k-stat-lessons" class="a3k-mono-num" style="color:#000000;">0 篇</strong>
                        </div>
                        <div>
                            <span style="color:#6E6E73;">首答正确率：</span>
                            <strong id="a3k-stat-acc1" class="a3k-mono-num" style="color:#0071E3;">--%</strong>
                        </div>
                    </div>
                    <div style="display:flex;justify-content:space-between;align-items:center;">
                        <div>
                            <span style="color:#6E6E73;">二答未全对：</span>
                            <strong id="a3k-stat-imperfect2" class="a3k-mono-num" style="color:#B25000;">0 篇</strong>
                        </div>
                        <div>
                            <span style="color:#6E6E73;">二答正确率：</span>
                            <strong id="a3k-stat-acc2" class="a3k-mono-num" style="color:#1E7E34;">--%</strong>
                        </div>
                    </div>
                </div>
                <button id="a3k-main-reset-stats-btn" type="button" class="a3k-top-btn" title="仅清零文章统计数据" style="padding:5px 11px;font-size:11.5px;flex-shrink:0;">重置统计</button>
            </div>

            <!-- 常驻超时看门狗计数栏（单篇完成后自动清零，主界面不设超时重置按钮） -->
            <div id="a3k-ai-watchdog-strip" style="display:flex;justify-content:space-between;align-items:center;padding:8px 16px;background:#FFFFFF;border-bottom:1px solid rgba(162,170,173,0.28);font-size:12px;">
                <div>
                    <span style="color:#6E6E73;">守护超时计数：</span>
                    <strong id="a3k-wd-guard-count" class="a3k-mono-num" style="color:#1D1D1F;">0 / 10</strong>
                </div>
                <div>
                    <span style="color:#6E6E73;">刷新超时计数：</span>
                    <strong id="a3k-wd-reload-count" class="a3k-mono-num" style="color:#1D1D1F;">0 / 3</strong>
                </div>
            </div>

            <div id="a3k-ai-body" style="padding:14px 16px;background:#FFFFFF;">
                <!-- 设置抽屉 (全中文配置项) -->
                <div id="a3k-ai-cfg-pane" style="display:none;margin-bottom:14px;padding:12px 12px 14px 12px;background:#F5F5F7;border:1px solid rgba(162,170,173,0.38);border-radius:12px;max-height:400px;overflow-y:auto;">
                    <div style="font-weight:700;color:#000000;margin-bottom:8px;font-size:12px;">1. 大模型接口配置</div>
                    <label style="display:block;margin-bottom:3px;color:#515154;font-size:12px;">接口地址 (兼容 OpenAI 格式)</label>
                    <input id="a3k-cfg-base" type="text" placeholder="https://api.deepseek.com" style="width:100%;margin-bottom:8px;" />
                    <label style="display:block;margin-bottom:3px;color:#515154;font-size:12px;">API 密钥 (API Key)</label>
                    <input id="a3k-cfg-key" type="password" placeholder="请输入您的 API Key" style="width:100%;margin-bottom:8px;" />
                    <label style="display:block;margin-bottom:3px;color:#515154;font-size:12px;">模型名称</label>
                    <input id="a3k-cfg-model" type="text" placeholder="deepseek-flash" style="width:100%;margin-bottom:14px;" />

                    <div style="font-weight:700;color:#000000;margin-bottom:8px;font-size:12px;">2. 首次与二次作答正确率控制 (%)</div>
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                        <label style="color:#1D1D1F;font-size:12.5px;">首次作答目标区间：</label>
                        <div style="display:flex;align-items:center;gap:5px;">
                            <input id="a3k-cfg-acc-min" type="number" min="0" max="100" style="width:58px;text-align:right;" />
                            <span style="color:#6E6E73;">% ~</span>
                            <input id="a3k-cfg-acc-max" type="number" min="0" max="100" style="width:58px;text-align:right;" />
                            <span style="color:#6E6E73;">%</span>
                        </div>
                    </div>
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
                        <label style="color:#1D1D1F;font-size:12.5px;">二次作答目标区间：</label>
                        <div style="display:flex;align-items:center;gap:5px;">
                            <input id="a3k-cfg-acc2-min" type="number" min="0" max="100" style="width:58px;text-align:right;" />
                            <span style="color:#6E6E73;">% ~</span>
                            <input id="a3k-cfg-acc2-max" type="number" min="0" max="100" style="width:58px;text-align:right;" />
                            <span style="color:#6E6E73;">%</span>
                        </div>
                    </div>

                    <div style="font-weight:700;color:#000000;margin-bottom:8px;font-size:12px;">3. 写作水平分级 (蓝思值与自定义提示词)</div>
                    <label style="display:block;margin-bottom:3px;color:#515154;font-size:12px;">当前蓝思值分数 (100 ~ 1700)</label>
                    <div style="display:flex;gap:8px;align-items:center;margin-bottom:8px;">
                        <input id="a3k-cfg-lexile" type="number" min="100" max="1700" step="10" style="width:94px;" />
                        <span id="a3k-lexile-tier-hint" style="color:#0071E3;font-size:12px;font-weight:500;">850L (中级 / 初中水平)</span>
                    </div>
                    <details id="a3k-adv-prompt-details" style="margin-bottom:14px;background:#FFFFFF;padding:8px 10px;border-radius:9px;border:1px solid rgba(162,170,173,0.4);">
                        <summary style="cursor:pointer;color:#1D1D1F;font-size:12px;font-weight:500;user-select:none;">高级选项：自定义写作提示词（填写后停用蓝思分级）</summary>
                        <div style="margin-top:7px;">
                            <div style="color:#6E6E73;font-size:11.5px;margin-bottom:5px;">留空则自动参考上方蓝思值分级；若填写下方内容，将忽略蓝思值并严格按自定义要求写作：</div>
                            <textarea id="a3k-cfg-custom-prompt" rows="3" placeholder="例如：请模仿普通初三学生的英语水平写作，使用常见日常词汇，句式自然朴实..." style="width:100%;resize:vertical;"></textarea>
                        </div>
                    </details>

                    <div style="font-weight:700;color:#000000;margin-bottom:8px;font-size:12px;">4. 分阶段拟人随机等待时间 (秒)</div>
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:7px;">
                        <label style="color:#1D1D1F;font-size:12.5px;">阅读文章停留：</label>
                        <div style="display:flex;align-items:center;gap:6px;">
                            <input id="a3k-cfg-read-min" type="number" min="1" max="600" style="width:60px;text-align:right;" />
                            <span style="color:#6E6E73;">~</span>
                            <input id="a3k-cfg-read-max" type="number" min="1" max="600" style="width:60px;text-align:right;" />
                        </div>
                    </div>
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:7px;">
                        <label style="color:#1D1D1F;font-size:12.5px;">回答选择题等待：</label>
                        <div style="display:flex;align-items:center;gap:6px;">
                            <input id="a3k-cfg-mc-min" type="number" min="1" max="600" style="width:60px;text-align:right;" />
                            <span style="color:#6E6E73;">~</span>
                            <input id="a3k-cfg-mc-max" type="number" min="1" max="600" style="width:60px;text-align:right;" />
                        </div>
                    </div>
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
                        <label style="color:#1D1D1F;font-size:12.5px;">回答简答/写作等待：</label>
                        <div style="display:flex;align-items:center;gap:6px;">
                            <input id="a3k-cfg-essay-min" type="number" min="1" max="600" style="width:60px;text-align:right;" />
                            <span style="color:#6E6E73;">~</span>
                            <input id="a3k-cfg-essay-max" type="number" min="1" max="600" style="width:60px;text-align:right;" />
                        </div>
                    </div>

                    <div style="font-weight:700;color:#000000;margin-bottom:8px;font-size:12px;">5. 超时保底与强制刷新保护 (单篇周期)</div>
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:7px;">
                        <label style="color:#1D1D1F;font-size:12.5px;">守护超时触发刷新 (次)：</label>
                        <input id="a3k-cfg-wd-guard" type="number" min="1" max="50" style="width:66px;text-align:right;" />
                    </div>
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
                        <label style="color:#1D1D1F;font-size:12.5px;">连续刷新触发暂停 (次)：</label>
                        <input id="a3k-cfg-wd-reload" type="number" min="1" max="20" style="width:66px;text-align:right;" />
                    </div>

                    <div style="font-weight:700;color:#000000;margin-bottom:8px;font-size:12px;">6. 自动化流程与弹窗策略 (仅自动运行开启时生效)</div>
                    <label style="display:flex;align-items:center;gap:8px;margin-bottom:7px;cursor:pointer;color:#1D1D1F;font-size:12.5px;">
                        <input id="a3k-chk-autosubmit" type="checkbox" />
                        <span>作答后经过拟人随机延时自动点击提交</span>
                    </label>
                    <label style="display:flex;align-items:center;gap:8px;margin-bottom:11px;cursor:pointer;color:#1D1D1F;font-size:12.5px;">
                        <input id="a3k-chk-autotransitions" type="checkbox" />
                        <span>自动跳过弹窗、错题重试、下一步跳转与完课流转</span>
                    </label>

                    <label style="display:block;margin-bottom:3px;color:#515154;font-size:12px;">完成写作 (WRITE) 后的操作</label>
                    <select id="a3k-cfg-finish-action" style="width:100%;margin-bottom:9px;">
                        <option value="my_lessons">自动前往课程列表挑选下一篇 5 步课程 (/my_lessons)</option>
                        <option value="home">停止运行并返回站点首页 (/home)</option>
                        <option value="stay">停止运行并停留在当前完成页面</option>
                        <option value="stretch">继续完成拓展练习 (Stretch Activity)</option>
                    </select>

                    <label style="display:block;margin-bottom:3px;color:#515154;font-size:12px;">文章评分弹窗处理方式</label>
                    <select id="a3k-cfg-rating-choice" style="width:100%;margin-bottom:9px;">
                        <option value="myself">自动选择「我自己挑选的」并随机打分</option>
                        <option value="teacher">自动选择「老师布置给我的」并随机打分</option>
                        <option value="close">直接点击右上角关闭评分弹窗 [X]</option>
                    </select>

                    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:15px;">
                        <label style="color:#515154;font-size:12.5px;">随机评分星级 (1-4 星)：</label>
                        <div style="display:flex;align-items:center;gap:6px;">
                            <input id="a3k-cfg-star-min" type="number" min="1" max="4" style="width:54px;text-align:right;" />
                            <span style="color:#6E6E73;">~</span>
                            <input id="a3k-cfg-star-max" type="number" min="1" max="4" style="width:54px;text-align:right;" />
                        </div>
                    </div>

                    <div style="display:flex;gap:8px;">
                        <button id="a3k-cfg-save" type="button" style="flex:1;padding:9px 12px;background:#0071E3;color:#FFFFFF;border:none;border-radius:9px;cursor:pointer;font-weight:600;font-size:12.5px;">保存设置</button>
                        <button id="a3k-cfg-reset-all" type="button" style="padding:9px 12px;background:#FFEBEA;color:#D70015;border:1px solid #FFBAB6;border-radius:9px;cursor:pointer;font-weight:600;font-size:12px;">重置统计与超时</button>
                    </div>
                </div>

                <!-- 主操作按钮区：左侧“自动运行”为主要颜色按钮，右侧“执行当前步骤”为次要颜色按钮 -->
                <div style="display:flex;gap:10px;margin-bottom:12px;">
                    <button id="a3k-btn-auto" type="button">自动运行：关闭</button>
                    <button id="a3k-btn-solve" type="button">执行当前步骤</button>
                </div>

                <!-- 主界面当前首答/二答正确率区间与成绩表核验状态卡片 -->
                <div style="margin-bottom:12px;padding:9px 12px;background:#F5F5F7;border:1px solid rgba(162,170,173,0.35);border-radius:10px;font-size:12px;">
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
                        <div>
                            <span style="color:#6E6E73;">首答目标：</span>
                            <strong id="a3k-acc1-range-label" class="a3k-mono-num" style="color:#000000;">75% ~ 100%</strong>
                        </div>
                        <div>
                            <span style="color:#6E6E73;">二答目标：</span>
                            <strong id="a3k-acc2-range-label" class="a3k-mono-num" style="color:#000000;">88% ~ 100%</strong>
                        </div>
                    </div>
                    <div id="a3k-acc-plan-label" style="color:#6E6E73;font-size:11.5px;border-top:1px solid rgba(162,170,173,0.28);padding-top:4px;">每篇课前自动预排，并在成绩表自动核验真实性</div>
                </div>

                <pre id="a3k-ai-status" style="margin:0;padding:10px 12px;background:#F5F5F7;border:1px solid rgba(162,170,173,0.35);border-radius:10px;color:#1D1D1F;white-space:pre-wrap;word-break:break-word;max-height:155px;overflow-y:auto;font-family:'SF Mono',Menlo,Consolas,'PingFang SC','Microsoft YaHei',monospace;font-size:11.5px;line-height:1.55;">已就绪（v${PROJECT_VERSION} LTS）。点击「自动运行」即可开始全流程工作。</pre>
            </div>
        `;

        document.body.appendChild(panel);
        statusBox = panel.querySelector('#a3k-ai-status');
        headerBadge = panel.querySelector('#a3k-ai-badge');
        timerLabelEl = panel.querySelector('#a3k-timer-label');
        timerClockEl = panel.querySelector('#a3k-timer-clock');
        timerFillEl = panel.querySelector('#a3k-timer-fill');
        skipWaitBtn = panel.querySelector('#a3k-btn-skip-wait');
        statsLessonsEl = panel.querySelector('#a3k-stat-lessons');
        statsAcc1El = panel.querySelector('#a3k-stat-acc1');
        statsImperfect2El = panel.querySelector('#a3k-stat-imperfect2');
        statsAcc2El = panel.querySelector('#a3k-stat-acc2');
        wdGuardCounterEl = panel.querySelector('#a3k-wd-guard-count');
        wdReloadCounterEl = panel.querySelector('#a3k-wd-reload-count');
        acc1RangeDisplayEl = panel.querySelector('#a3k-acc1-range-label');
        acc2RangeDisplayEl = panel.querySelector('#a3k-acc2-range-label');
        accPlanDisplayEl = panel.querySelector('#a3k-acc-plan-label');

        renderStatsStrip();
        renderWatchdogStrip();
        renderAccuracyRangeBanner();
        setAutoButtonVisual(autoEnabled);

        if (watchdogState.pausedByWatchdog) {
            setStatus(
                `[超时保护已暂停] 先前在「${
                    watchdogState.activeStepLabel || '卡住页面'
                }」连续强制刷新达 ${config.maxReloadRetries} 次上限。检查页面正常后点击「自动运行」即可恢复。`
            );
        }

        // 门户首页按钮：跳转到 https://www.coldday.net
        panel.querySelector('#a3k-portal-home-btn').addEventListener('click', () => {
            window.open(PORTAL_HOME_URL, '_blank', 'noopener,noreferrer');
        });

        skipWaitBtn.addEventListener('click', () => {
            if (typeof timerState.skipResolver === 'function') {
                timerState.skipResolver();
            }
        });

        // 主界面重置按钮：仅重置统计数字
        panel.querySelector('#a3k-main-reset-stats-btn').addEventListener('click', () => {
            resetStats();
            setStatus('已重置所有文章统计数据（首答与二答记录已清零）。');
        });

        const baseInput = panel.querySelector('#a3k-cfg-base');
        const keyInput = panel.querySelector('#a3k-cfg-key');
        const modelInput = panel.querySelector('#a3k-cfg-model');
        const accMinInput = panel.querySelector('#a3k-cfg-acc-min');
        const accMaxInput = panel.querySelector('#a3k-cfg-acc-max');
        const acc2MinInput = panel.querySelector('#a3k-cfg-acc2-min');
        const acc2MaxInput = panel.querySelector('#a3k-cfg-acc2-max');
        const lexileInput = panel.querySelector('#a3k-cfg-lexile');
        const lexileHint = panel.querySelector('#a3k-lexile-tier-hint');
        const customPromptInput = panel.querySelector('#a3k-cfg-custom-prompt');
        const advPromptDetails = panel.querySelector('#a3k-adv-prompt-details');

        const readMinInput = panel.querySelector('#a3k-cfg-read-min');
        const readMaxInput = panel.querySelector('#a3k-cfg-read-max');
        const mcMinInput = panel.querySelector('#a3k-cfg-mc-min');
        const mcMaxInput = panel.querySelector('#a3k-cfg-mc-max');
        const essayMinInput = panel.querySelector('#a3k-cfg-essay-min');
        const essayMaxInput = panel.querySelector('#a3k-cfg-essay-max');

        const wdGuardInput = panel.querySelector('#a3k-cfg-wd-guard');
        const wdReloadInput = panel.querySelector('#a3k-cfg-wd-reload');

        const ratingChoiceSelect = panel.querySelector('#a3k-cfg-rating-choice');
        const finishActionSelect = panel.querySelector('#a3k-cfg-finish-action');
        const starMinInput = panel.querySelector('#a3k-cfg-star-min');
        const starMaxInput = panel.querySelector('#a3k-cfg-star-max');

        const autoSubmitChk = panel.querySelector('#a3k-chk-autosubmit');
        const autoTransitionsChk = panel.querySelector('#a3k-chk-autotransitions');

        function updateLexileHintDisplay() {
            const hasCustom = customPromptInput.value.trim().length > 0;
            if (hasCustom) {
                lexileHint.textContent = '已由自定义提示词接管';
                lexileHint.style.color = '#B25000';
            } else {
                lexileHint.textContent = describeLexileBand(lexileInput.value);
                lexileHint.style.color = '#0071E3';
            }
        }

        function syncInputs() {
            baseInput.value = config.apiBase ?? '';
            keyInput.value = config.apiKey ?? '';
            modelInput.value = config.model ?? '';
            accMinInput.value = config.accMinPct ?? 75;
            accMaxInput.value = config.accMaxPct ?? 100;
            acc2MinInput.value = config.acc2MinPct ?? 88;
            acc2MaxInput.value = config.acc2MaxPct ?? 100;

            lexileInput.value = config.lexileScore ?? 850;
            customPromptInput.value = config.customWritingPrompt || '';
            if ((config.customWritingPrompt || '').trim().length > 0) {
                advPromptDetails.open = true;
            }
            updateLexileHintDisplay();

            readMinInput.value = config.readMinSec ?? 18;
            readMaxInput.value = config.readMaxSec ?? 38;
            mcMinInput.value = config.mcMinSec ?? 7;
            mcMaxInput.value = config.mcMaxSec ?? 18;
            essayMinInput.value = config.essayMinSec ?? 16;
            essayMaxInput.value = config.essayMaxSec ?? 35;

            wdGuardInput.value = config.maxGuardRetries ?? 10;
            wdReloadInput.value = config.maxReloadRetries ?? 3;

            ratingChoiceSelect.value = config.ratingAccessChoice || 'myself';
            finishActionSelect.value = config.finishAction || 'my_lessons';
            starMinInput.value = config.ratingMinStars ?? 2;
            starMaxInput.value = config.ratingMaxStars ?? 4;

            autoSubmitChk.checked = Boolean(config.autoSubmit);
            autoTransitionsChk.checked = Boolean(config.autoTransitions);
            renderAccuracyRangeBanner();
            renderWatchdogStrip();
        }
        syncInputs();

        lexileInput.addEventListener('input', updateLexileHintDisplay);
        customPromptInput.addEventListener('input', updateLexileHintDisplay);

        panel.querySelector('#a3k-ai-cfg-toggle').addEventListener('click', () => {
            const body = panel.querySelector('#a3k-ai-body');
            const minBtn = panel.querySelector('#a3k-ai-min-toggle');
            if (body.style.display === 'none') {
                body.style.display = 'block';
                minBtn.textContent = '收起';
            }
            const pane = panel.querySelector('#a3k-ai-cfg-pane');
            pane.style.display = pane.style.display === 'none' ? 'block' : 'none';
        });

        panel.querySelector('#a3k-ai-min-toggle').addEventListener('click', (e) => {
            const body = panel.querySelector('#a3k-ai-body');
            const hidden = body.style.display === 'none';
            body.style.display = hidden ? 'block' : 'none';
            e.target.textContent = hidden ? '收起' : '展开';
        });

        panel.querySelector('#a3k-cfg-save').addEventListener('click', () => {
            const candidate = {
                apiBase: baseInput.value.trim(),
                apiKey: keyInput.value.trim(),
                model: modelInput.value.trim(),
                accMinPct: accMinInput.value.trim(),
                accMaxPct: accMaxInput.value.trim(),
                acc2MinPct: acc2MinInput.value.trim(),
                acc2MaxPct: acc2MaxInput.value.trim(),
                lexileScore: lexileInput.value.trim(),
                customWritingPrompt: customPromptInput.value.trim(),
                readMinSec: readMinInput.value.trim(),
                readMaxSec: readMaxInput.value.trim(),
                mcMinSec: mcMinInput.value.trim(),
                mcMaxSec: mcMaxInput.value.trim(),
                essayMinSec: essayMinInput.value.trim(),
                essayMaxSec: essayMaxInput.value.trim(),
                maxGuardRetries: wdGuardInput.value.trim(),
                maxReloadRetries: wdReloadInput.value.trim(),
                autoSubmit: autoSubmitChk.checked,
                autoTransitions: autoTransitionsChk.checked,
                ratingAccessChoice: ratingChoiceSelect.value,
                finishAction: finishActionSelect.value,
                ratingMinStars: starMinInput.value.trim(),
                ratingMaxStars: starMaxInput.value.trim()
            };

            const validation = validateConfigValues(candidate);
            if (!validation.valid) {
                showConfigValidationPopup(validation.errors, '无法保存设置 · 填写内容有误');
                return;
            }

            config.apiBase = candidate.apiBase;
            config.apiKey = candidate.apiKey;
            config.model = candidate.model;
            config.accMinPct = Number(candidate.accMinPct);
            config.accMaxPct = Number(candidate.accMaxPct);
            config.acc2MinPct = Number(candidate.acc2MinPct);
            config.acc2MaxPct = Number(candidate.acc2MaxPct);
            config.lexileScore = candidate.lexileScore !== '' ? parseInt(candidate.lexileScore, 10) : 850;
            config.customWritingPrompt = candidate.customWritingPrompt;
            config.readMinSec = Number(candidate.readMinSec);
            config.readMaxSec = Number(candidate.readMaxSec);
            config.mcMinSec = Number(candidate.mcMinSec);
            config.mcMaxSec = Number(candidate.mcMaxSec);
            config.essayMinSec = Number(candidate.essayMinSec);
            config.essayMaxSec = Number(candidate.essayMaxSec);
            config.maxGuardRetries = parseInt(candidate.maxGuardRetries, 10);
            config.maxReloadRetries = parseInt(candidate.maxReloadRetries, 10);
            config.autoSubmit = Boolean(candidate.autoSubmit);
            config.autoTransitions = Boolean(candidate.autoTransitions);
            config.ratingAccessChoice = candidate.ratingAccessChoice;
            config.finishAction = candidate.finishAction;
            config.ratingMinStars = candidate.ratingMinStars !== '' ? parseInt(candidate.ratingMinStars, 10) : 2;
            config.ratingMaxStars = candidate.ratingMaxStars !== '' ? parseInt(candidate.ratingMaxStars, 10) : 4;

            saveConfig(config);
            if (isLessonPage()) {
                getOrInitLessonPlan(getCurrentLessonKey());
            }
            syncInputs();
            panel.querySelector('#a3k-ai-cfg-pane').style.display = 'none';
            setStatus(
                `设置已保存。模型：${config.model} | 首答目标：${config.accMinPct}%~${config.accMaxPct}% | 二答目标：${config.acc2MinPct}%~${config.acc2MaxPct}%。`
            );
        });

        // 设置菜单重置按钮：同时重置统计数字与超时计数器
        panel.querySelector('#a3k-cfg-reset-all').addEventListener('click', () => {
            resetStats();
            resetWatchdogCounters(true, isLessonPage() ? getCurrentLessonKey() : '');
            refreshIdleOrScanTelemetry();
            setStatus('已同时重置所有文章统计数据与超时计数器。');
        });

        autoSubmitChk.addEventListener('change', () => {
            config.autoSubmit = autoSubmitChk.checked;
            saveConfig(config);
        });

        autoTransitionsChk.addEventListener('change', () => {
            config.autoTransitions = autoTransitionsChk.checked;
            saveConfig(config);
            renderTelemetry();
        });

        panel.querySelector('#a3k-btn-solve').addEventListener('click', () => {
            if (!ensureCurrentConfigValidOrPopup('无法执行当前步骤')) return;
            if (watchdogState.pausedByWatchdog) {
                resetWatchdogCounters(true, isLessonPage() ? getCurrentLessonKey() : '');
            }
            lastSolvedSignature = '';
            lastTransitionSig = '';
            refreshIdleOrScanTelemetry();
            solveCurrentStep(false);
        });

        const autoBtn = panel.querySelector('#a3k-btn-auto');
        autoBtn.addEventListener('click', () => {
            const turningOn = !autoEnabled;
            if (turningOn) {
                if (!ensureCurrentConfigValidOrPopup('无法开启自动运行')) {
                    return;
                }
                if (watchdogState.pausedByWatchdog) {
                    resetWatchdogCounters(true, isLessonPage() ? getCurrentLessonKey() : '');
                }
            }

            setPersistedAutoState(turningOn);
            if (!autoEnabled) {
                refreshIdleOrScanTelemetry();
                setStatus('自动运行已关闭：已即时停止所有自动提交、弹窗处理与页面跳转。');
            } else {
                handledDoneLessonKey = '';
                myLessonsPageEnteredAt = Date.now();
                triedMyLessonsTabs.clear();
                nextScanAt = Date.now() + SCAN_INTERVAL_MS;
                refreshIdleOrScanTelemetry();
                setStatus(
                    isMyLessonsPage()
                        ? '自动运行已开启：正在 /my_lessons 筛选下一篇未完成的 5 步课程...'
                        : '自动运行已开启：全流程自动化工作中。'
                );
                solveCurrentStep(true);
            }
        });

        // 拖拽移动面板支持
        const header = panel.querySelector('#a3k-ai-header');
        let dragging = false;
        let startX = 0;
        let startY = 0;
        let origRight = 20;
        let origBottom = 20;

        header.addEventListener('mousedown', (e) => {
            if (e.target.closest('button, a')) return;
            dragging = true;
            startX = e.clientX;
            startY = e.clientY;
            const rect = panel.getBoundingClientRect();
            origRight = window.innerWidth - rect.right;
            origBottom = window.innerHeight - rect.bottom;
        });

        window.addEventListener('mousemove', (e) => {
            if (!dragging) return;
            const dx = e.clientX - startX;
            const dy = e.clientY - startY;
            panel.style.right = Math.max(0, origRight - dx) + 'px';
            panel.style.bottom = Math.max(0, origBottom - dy) + 'px';
        });

        window.addEventListener('mouseup', () => {
            dragging = false;
        });
    }

    // =========================================================================
    // 5. 心跳调度器与单页应用路由钩子
    // =========================================================================

    let lastGuardCheckAt = 0;

    function startHeartbeat() {
        if (autoEnabled) {
            const initialCheck = validateConfigValues(config);
            if (!initialCheck.valid) {
                setPersistedAutoState(false);
                setTimeout(() => {
                    showConfigValidationPopup(initialCheck.errors, '自动运行已暂停 · 设置未完成');
                }, 400);
            }
        }

        if (isLessonPage()) {
            const curKey = getCurrentLessonKey();
            getOrInitLessonPlan(curKey);
            if (watchdogState.lessonKey && watchdogState.lessonKey !== curKey && !watchdogState.pausedByWatchdog) {
                resetWatchdogCounters(true, curKey);
            }
        }
        refreshIdleOrScanTelemetry();

        setInterval(async () => {
            renderTelemetry();

            if (!autoEnabled && isLessonPage() && !isRunning) {
                const container = getActiveTodoContainer();
                if (container) {
                    const txt = container.innerText || '';
                    if (/\bresults\s+table\b/i.test(txt) && !location.pathname.toLowerCase().includes('stretch')) {
                        const plan = getOrInitLessonPlan(getCurrentLessonKey());
                        if (plan && !plan.tableVerified) {
                            const rep = verifyAndCalibrateWithResultsTable(plan, container, txt.trim());
                            if (rep) setStatus(rep);
                        }
                    }
                }
            }

            if (!autoEnabled || watchdogState.pausedByWatchdog) return;
            if (isRunning || isHandlingPopup) return;

            const now = Date.now();

            if (isMyLessonsPage()) {
                if (now - lastGuardCheckAt >= 1300) {
                    lastGuardCheckAt = now;
                    await handleMyLessonsAutoQueue(false);
                }
                return;
            }

            if (!isLessonPage()) return;

            if (config.autoTransitions && now - lastGuardCheckAt >= 1100) {
                lastGuardCheckAt = now;
                const popped = await checkAndHandlePopups(false);
                if (popped) return;

                const snap = inspectCurrentStep();
                if (isTransitionStepType(snap.stepType)) {
                    isRunning = true;
                    try {
                        await executeTransitionStep(snap, false);
                    } finally {
                        isRunning = false;
                        refreshIdleOrScanTelemetry();
                    }
                    return;
                }

            }

            if (autoEnabled && !isRunning && !isHandlingPopup && !watchdogState.pausedByWatchdog && now >= nextScanAt) {
                nextScanAt = now + SCAN_INTERVAL_MS;
                solveCurrentStep(true);
            }
        }, 150);
    }

    function onRouteChanged() {
        clearSolvedSignatureState();
        lastTransitionSig = '';
        unknownRenderStreak = 0;
        if (isMyLessonsPage()) {
            myLessonsPageEnteredAt = Date.now();
            triedMyLessonsTabs.clear();
        } else if (isLessonPage()) {
            const curKey = getCurrentLessonKey();
            getOrInitLessonPlan(curKey);
            if (watchdogState.lessonKey && watchdogState.lessonKey !== curKey && !watchdogState.pausedByWatchdog) {
                resetWatchdogCounters(true, curKey);
            }
        }
        refreshIdleOrScanTelemetry();
    }

    function hookSpaNavigation() {
        const origPush = history.pushState;
        const origReplace = history.replaceState;
        history.pushState = function (...args) {
            const ret = origPush.apply(this, args);
            onRouteChanged();
            return ret;
        };
        history.replaceState = function (...args) {
            const ret = origReplace.apply(this, args);
            onRouteChanged();
            return ret;
        };
        window.addEventListener('popstate', onRouteChanged);
    }

    hookSpaNavigation();
    const bootTimer = setInterval(() => {
        if (document.body && (document.querySelector('#a3k-app-container') || document.readyState === 'complete')) {
            clearInterval(bootTimer);
            mountPanel();
            startHeartbeat();
        }
    }, 600);
})();
