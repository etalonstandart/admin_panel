/*
 * STM legacy report-folder migration.
 * Factory meter serial and report date are extracted ONLY from the folder name.
 * report_info.txt is not read or used for matching; it is packed unchanged into the ZIP.
 */
(function () {
    'use strict';

    let legacyFolderPlan = [];
    let migrationRunning = false;
    let pauseRequested = false;
    let analysisToken = 0;
    window.legacyFolderMigrationRunning = false;

    function normalizeSerial(value) {
        return String(value == null ? '' : value).trim().replace(/\D/g, '');
    }

    function normalizeDate(value) {
        // У некоторых папок после даты стоит служебный символ '+'.
        // Поддерживаем оба формата: YYYY-MM-DD+ и DD.MM.YYYY+.
        const text = String(value == null ? '' : value).trim().replace(/\s*\+$/, '');
        let match = text.match(/(\d{4})[-.](\d{1,2})[-.](\d{1,2})/);
        if (match) return match[1] + '-' + String(match[2]).padStart(2, '0') + '-' + String(match[3]).padStart(2, '0');
        match = text.match(/(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{4})/);
        if (match) return match[3] + '-' + String(match[2]).padStart(2, '0') + '-' + String(match[1]).padStart(2, '0');
        return '';
    }

    function folderIdentity(folderName) {
        const match = String(folderName || '').trim().match(/^(\d{6,24})(?=$|[_\s-])/);
        if (!match) return { serial: '', date: '' };
        return { serial: match[1], date: normalizeDate(String(folderName).slice(match[1].length)) };
    }

    function getFolderGroups(fileList) {
        const groups = new Map();
        Array.from(fileList || []).forEach(file => {
            const parts = String(file.webkitRelativePath || '').split('/').filter(Boolean);
            if (parts.length < 3) return;
            const parent = parts[0];
            const folderName = parts[1];
            const relativePath = parts.slice(2).join('/');
            if (!folderName || !relativePath) return;
            const key = parent + '/' + folderName;
            if (!groups.has(key)) groups.set(key, { key, folderName, files: [], totalBytes: 0, hasReportInfo: false });
            const group = groups.get(key);
            group.files.push({ file, relativePath });
            group.totalBytes += Number(file.size || 0);
            if (String(file.name || '').toLowerCase() === 'report_info.txt') group.hasReportInfo = true;
        });
        return Array.from(groups.values()).sort((a, b) => a.folderName.localeCompare(b.folderName, 'ru', { numeric: true }));
    }

    function readyItem(item) { return item.status === 'ready' || item.status === 'manual-ready'; }

    function openFoldersImportModal() {
        if (typeof isInlineEditing !== 'undefined' && isInlineEditing) return alert('Сначала завершите групповую правку таблицы.');
        if (migrationRunning) return;
        document.getElementById('legacyFoldersInput').value = '';
        document.getElementById('legacyFolderSelectionName').textContent = 'Папка не выбрана';
        document.getElementById('legacyFolderStatus').textContent =
            dbList.some(item => item.legacyId) ? 'Выберите родительскую папку с папками отчётов.' : 'Сначала импортируйте Excel через кнопку «Импорт из Excel».';
        document.getElementById('legacyFolderSummary').hidden = true;
        document.getElementById('legacyFolderIssuesList').innerHTML = '';
        document.getElementById('legacyMigrationProgressWrap').hidden = true;
        document.getElementById('legacyMigrationStartBtn').disabled = true;
        document.getElementById('legacyMigrationPauseBtn').disabled = true;
        document.getElementById('legacyMigrationCloseBtn').disabled = false;
        legacyFolderPlan = [];
        openModal('migrationFoldersModal');
    }

    function closeFoldersImportModal() {
        if (migrationRunning) return alert('Перенос выполняется. Сначала остановите его после текущей папки.');
        closeModal('migrationFoldersModal');
    }

    function renderAnalysis() {
        const ready = legacyFolderPlan.filter(readyItem);
        const already = legacyFolderPlan.filter(item => item.status === 'already-linked');
        const issues = legacyFolderPlan.filter(item => !readyItem(item) && item.status !== 'already-linked');
        document.getElementById('legacyFolderSummary').hidden = false;
        document.getElementById('legacyFolderCount').textContent = String(legacyFolderPlan.length);
        document.getElementById('legacyFolderMatched').textContent = String(ready.length);
        document.getElementById('legacyFolderAlready').textContent = String(already.length);
        document.getElementById('legacyFolderIssues').textContent = String(issues.length);
        const details = issues.slice(0, 120).map(item => {
            const index = legacyFolderPlan.indexOf(item);
            let html = '<div style="padding:8px 9px; border-bottom:1px solid var(--border-color);"><b>' + escapeHTML(item.folderName) + '</b><br>' + escapeHTML(item.reason);
            if (item.candidates && item.candidates.length) {
                const options = item.candidates.map(record => {
                    const label = [record.legacyId || '', record.date || 'без даты', record.objectName || 'без названия', record.address || '', record.installer || ''].join(' | ');
                    return '<option value="' + escapeHTML(record.id) + '">' + escapeHTML(label) + '</option>';
                }).join('');
                html += '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:7px;">' +
                    '<select id="legacyManualChoice_' + index + '" style="min-width:220px;flex:1;"><option value="">Выберите запись из таблицы...</option>' + options + '</select>' +
                    '<button type="button" class="btn btn-primary btn-small" onclick="applyLegacyManualMatch(' + index + ')">Привязать</button></div>';
            }
            return html + '</div>';
        }).join('');
        document.getElementById('legacyFolderIssuesList').innerHTML =
            '<div style="font-weight:700;margin:8px 0;">' + (issues.length ? 'Папки, требующие проверки (показаны первые 120):' : 'Все папки сопоставлены однозначно.') + '</div>' + details;
        const start = document.getElementById('legacyMigrationStartBtn');
        start.disabled = ready.length === 0;
        start.textContent = ready.length ? 'Начать перенос ' + ready.length + ' папок' : 'Нет папок для переноса';
        document.getElementById('legacyFolderStatus').textContent =
            'Проверено: ' + legacyFolderPlan.length + '. Готовы: ' + ready.length + '. Уже привязано: ' + already.length + '. Требуют проверки: ' + issues.length + '. База и Storage на этапе проверки не изменялись.';
    }

    async function analyzeLegacyFolders(event) {
        const files = event.target.files;
        if (!files || !files.length) return;
        const token = ++analysisToken;
        const status = document.getElementById('legacyFolderStatus');
        document.getElementById('legacyMigrationStartBtn').disabled = true;
        document.getElementById('legacyFolderSummary').hidden = true;
        document.getElementById('legacyFolderIssuesList').innerHTML = '';
        legacyFolderPlan = [];
        status.textContent = 'Сканирование выбранной папки...';
        const firstRelativePath = files[0].webkitRelativePath || '';
        document.getElementById('legacyFolderSelectionName').textContent = firstRelativePath.split('/')[0] || 'Выбрана папка';
        try {
            if (!firstRelativePath) throw new Error('Браузер не передал относительные пути. Откройте админку в актуальном Chrome или Edge на компьютере.');
            const groups = getFolderGroups(files);
            if (!groups.length) throw new Error('Не найдены папки отчётов. Выберите родительскую папку, внутри которой расположены папки объектов.');
            const recordsBySerial = new Map();
            const legacyIdCounts = new Map();
            dbList.forEach(record => {
                const legacyId = String(record.legacyId || '').trim();
                if (legacyId) legacyIdCounts.set(legacyId, (legacyIdCounts.get(legacyId) || 0) + 1);
                if (record.deletedAt) return;
                const serial = normalizeSerial(record.serial);
                if (!serial) return;
                if (!recordsBySerial.has(serial)) recordsBySerial.set(serial, []);
                recordsBySerial.get(serial).push(record);
            });
            const plan = [];
            let checked = 0;
            for (const group of groups) {
                if (token !== analysisToken) return;
                checked++;
                const identity = folderIdentity(group.folderName);
                const item = {
                    key: group.key, folderName: group.folderName, serialFromFolder: identity.serial, folderDate: identity.date,
                    files: group.files, totalBytes: group.totalBytes, hasReportInfo: group.hasReportInfo,
                    record: null, candidates: [], status: '', reason: ''
                };
                if (!identity.serial) {
                    item.status = 'invalid-name'; item.reason = 'В начале названия папки не найден заводской номер (цифры до разделителя).';
                    plan.push(item); continue;
                }
                const candidates = (recordsBySerial.get(identity.serial) || []).slice();
                item.candidates = candidates;
                if (!candidates.length) {
                    item.status = 'not-found'; item.reason = 'В таблице не найден заводской номер из названия папки.';
                    plan.push(item); continue;
                }
                let narrowed = candidates;
                if (!identity.date) {
                    item.status = 'date-unrecognized';
                    item.reason = 'Не удалось распознать дату в названии папки. Автоматическая привязка запрещена; проверьте дату вручную.';
                    plan.push(item);
                    continue;
                }
                narrowed = candidates.filter(record => normalizeDate(record.date) === identity.date);
                if (narrowed.length === 1) {
                    const target = narrowed[0];
                    const legacyId = String(target.legacyId || '').trim();
                    if (legacyId && legacyIdCounts.get(legacyId) !== 1) {
                        item.status = 'invalid-legacy-id'; item.reason = 'legacyId повторяется в базе. Проверьте импорт Excel.';
                    } else if (target.storagePath) {
                        item.record = target; item.status = 'already-linked'; item.reason = 'У записи уже указан путь к ZIP. Существующую привязку не меняем.';
                    } else {
                        item.record = target; item.status = 'ready';
                        item.reason = 'Совпадение по заводскому номеру из названия папки' + (identity.date ? ' и дате из названия папки.' : '.');
                    }
                } else if (narrowed.length > 1) {
                    item.candidates = narrowed; item.status = 'ambiguous';
                    item.reason = 'Несколько строк с одинаковым номером и датой. Выберите правильную запись вручную.';
                } else if (identity.date && candidates.length > 1) {
                    item.candidates = candidates; item.status = 'date-not-matched';
                    item.reason = 'Номер совпадает, но дата папки не совпала со строками Excel. Проверьте вручную.';
                } else {
                    item.status = 'date-conflict'; item.reason = 'Дата папки не совпадает с датой записи. Автоматическая привязка запрещена.';
                }
                if (item.status === 'ready' && !item.hasReportInfo) item.warning = 'В папке нет report_info.txt; остальные файлы будут включены в ZIP.';
                plan.push(item);
                if (checked % 100 === 0) { status.textContent = 'Проверено папок: ' + checked + ' из ' + groups.length + '...'; await new Promise(resolve => setTimeout(resolve, 0)); }
            }
            const targets = new Map();
            plan.filter(item => item.status === 'ready').forEach(item => {
                if (!targets.has(item.record.id)) targets.set(item.record.id, []);
                targets.get(item.record.id).push(item);
            });
            targets.forEach(items => {
                if (items.length > 1) items.forEach(item => {
                    item.status = 'duplicate-folder-target';
                    item.reason = 'Несколько папок претендуют на одну запись. Нужна ручная проверка.';
                    item.candidates = [item.record]; item.record = null;
                });
            });
            legacyFolderPlan = plan;
            renderAnalysis();
        } catch (error) {
            console.error('STM Admin: folder analysis failed:', error);
            status.textContent = error && error.message ? error.message : 'Не удалось проверить выбранную папку.';
            status.style.color = 'var(--danger-color)';
        } finally { event.target.value = ''; }
    }

    function applyLegacyManualMatch(index) {
        const item = legacyFolderPlan[index];
        if (!item || !item.candidates || !item.candidates.length) return;
        const select = document.getElementById('legacyManualChoice_' + index);
        const record = item.candidates.find(candidate => candidate.id === (select && select.value));
        if (!record) return alert('Выберите запись из таблицы.');
        if (normalizeSerial(record.serial) !== item.serialFromFolder) return alert('Заводской номер записи не совпадает с номером в названии папки. Привязка запрещена.');
        if (item.folderDate && normalizeDate(record.date) !== item.folderDate) return alert('Дата записи не совпадает с датой в названии папки. Выберите строку с правильной датой.');
        const legacyId = String(record.legacyId || '').trim();
        if (legacyId && legacyFolderPlan.some((other, otherIndex) =>
            otherIndex !== index && readyItem(other) && other.record &&
            String(other.record.legacyId || '').trim() === legacyId)) {
            return alert('Эта запись использует legacyId, уже выбранный для другой папки.');
        }
        if (record.storagePath) return alert('У выбранной записи уже есть привязанный ZIP.');
        const alreadyUsed = legacyFolderPlan.some((other, otherIndex) => otherIndex !== index && readyItem(other) && other.record && other.record.id === record.id);
        if (alreadyUsed) return alert('Эта запись уже выбрана для другой папки.');
        item.record = record; item.status = 'manual-ready';
        item.reason = 'Запись выбрана вручную. Заводской номер проверен по названию папки.';
        renderAnalysis();
    }

    function makeContentDisposition(filename) {
        const safe = String(filename || 'archive.zip').split(/[\\/]/).pop();
        const ascii = safe.replace(/[\r\n]/g, '_').replace(/["\\;]/g, '_').replace(/[^\x20-\x7E]/g, '_') || 'archive.zip';
        const encoded = encodeURIComponent(safe).replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase());
        return 'attachment; filename="' + ascii + '"; filename*=UTF-8\'\'' + encoded;
    }

    function setProgress(done, total, folderName, step) {
        const percent = total ? Math.floor(done / total * 100) : 0;
        document.getElementById('legacyMigrationProgressText').textContent = step + ': ' + folderName + ' (' + done + ' из ' + total + ')';
        document.getElementById('legacyMigrationProgressPercent').textContent = percent + '%';
        document.getElementById('legacyMigrationProgressBar').style.width = percent + '%';
    }

    async function migrateFolder(item) {
        const record = item.record;
        const legacyId = String(record.legacyId || '').trim();
        const migrationIdentity = legacyId ? 'legacy:' + legacyId : 'record:' + String(record.id);
        if (!record.id) throw new Error('У записи отсутствует уникальный ключ базы данных.');
        const archiveName = item.folderName.replace(/[\\/]/g, '_') + '.zip';
        const storagePath = 'reports/migrated/' + record.id + '.zip';
        const fileRef = storage.ref().child(storagePath);
        let existingMetadata = null;
        try { existingMetadata = await fileRef.getMetadata(); }
        catch (error) { if (!error || error.code !== 'storage/object-not-found') throw error; }
        if (existingMetadata) {
            const meta = existingMetadata.customMetadata || {};
            if (meta.recordId !== String(record.id) || meta.migrationIdentity !== migrationIdentity ||
                meta.sourceFolder !== item.folderName || meta.archiveName !== archiveName) {
                throw new Error('В целевом Storage-пути уже находится другой файл. Он не будет перезаписан.');
            }
        } else {
            const zip = new JSZip();
            item.files.forEach(entry => {
                const safePath = String(entry.relativePath || '').replace(/\\/g, '/').split('/').filter(part => part && part !== '.' && part !== '..').join('/');
                if (!safePath) return;
                zip.file(safePath, entry.file, { date: entry.file.lastModified ? new Date(entry.file.lastModified) : new Date() });
            });
            const zipBlob = await zip.generateAsync({
                type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 1 }
            }, metadata => {
                document.getElementById('legacyMigrationProgressText').textContent =
                    'Упаковка ' + item.folderName + ': ' + Math.floor(metadata.percent) + '%';
            });
            const maxBytes = 100 * 1024 * 1024;
            if (zipBlob.size >= maxBytes) throw new Error('ZIP получился ' + (zipBlob.size / 1024 / 1024).toFixed(1) + ' МБ. Лимит Storage — менее 100 МБ.');
            await fileRef.put(zipBlob, {
                contentType: 'application/zip',
                contentDisposition: makeContentDisposition(archiveName),
                customMetadata: {
                    recordId: String(record.id), legacyId: legacyId, migrationIdentity: migrationIdentity,
                    sourceFolder: item.folderName, archiveName: archiveName, migrationVersion: '2'
                }
            });
        }
        const migrationData = {
            storagePath: storagePath, archiveName: archiveName, legacyArchiveMigration: true,
            legacyFolderName: item.folderName, legacyMigratedAt: Date.now(), legacyMigrationStatus: 'completed'
        };
        await dbRef.child(record.id).update(migrationData);
        Object.assign(record, migrationData);
    }

    async function startLegacyFoldersMigration() {
        if (migrationRunning) return;
        if (typeof JSZip === 'undefined') return alert('Библиотека упаковки ZIP не загрузилась. Обновите страницу и попробуйте снова.');
        const ready = legacyFolderPlan.filter(readyItem);
        if (!ready.length) return alert('Нет однозначно сопоставленных папок для переноса.');
        const confirmed = confirm('Будет обработано ' + ready.length + ' папок. Для каждой создаётся отдельный ZIP в reports/migrated/, затем путь запишется в запись stm-pwa. report_info.txt останется внутри ZIP без изменений. Продолжить?');
        if (!confirmed) return;
        migrationRunning = true; window.legacyFolderMigrationRunning = true; pauseRequested = false;
        document.getElementById('legacyMigrationStartBtn').disabled = true;
        document.getElementById('legacyMigrationPauseBtn').disabled = false;
        document.getElementById('legacyMigrationCloseBtn').disabled = true;
        document.getElementById('legacyMigrationProgressWrap').hidden = false;
        let done = 0, succeeded = 0, failed = 0;
        const errors = [];
        try {
            for (const item of ready) {
                if (pauseRequested) break;
                try {
                    setProgress(done, ready.length, item.folderName, 'Упаковка и загрузка');
                    await migrateFolder(item);
                    item.status = 'already-linked'; item.reason = 'Архив успешно загружен и привязан.';
                    succeeded++;
                } catch (error) {
                    failed++;
                    errors.push({ folderName: item.folderName, message: error && error.message ? error.message : 'неизвестная ошибка' });
                    console.error('STM Admin: migration folder failed:', item.folderName, error);
                }
                done++;
                setProgress(done, ready.length, item.folderName, 'Обработано');
                document.getElementById('legacyFolderStatus').textContent = 'Перенос: успешно ' + succeeded + ', ошибок ' + failed + ', осталось ' + (ready.length - done) + '.';
                await new Promise(resolve => setTimeout(resolve, 0));
            }
        } finally {
            migrationRunning = false; window.legacyFolderMigrationRunning = false;
            document.getElementById('legacyMigrationPauseBtn').disabled = true;
            document.getElementById('legacyMigrationPauseBtn').textContent = 'Остановить после текущей папки';
            document.getElementById('legacyMigrationCloseBtn').disabled = false;
            const paused = pauseRequested && done < ready.length;
            if (errors.length) {
                const errorHtml = errors.map(entry => '<div style="padding:6px 8px;color:var(--danger-color);border-bottom:1px solid var(--border-color);"><b>' + escapeHTML(entry.folderName) + '</b> — ' + escapeHTML(entry.message) + '</div>').join('');
                document.getElementById('legacyFolderIssuesList').insertAdjacentHTML('beforeend', '<div style="font-weight:700;color:var(--danger-color);margin-top:12px;">Ошибки переноса:</div>' + errorHtml);
            }
            renderAnalysis();
            if (errors.length) {
                const errorHtml = errors.map(entry => '<div style="padding:6px 8px;color:var(--danger-color);border-bottom:1px solid var(--border-color);"><b>' + escapeHTML(entry.folderName) + '</b> — ' + escapeHTML(entry.message) + '</div>').join('');
                document.getElementById('legacyFolderIssuesList').insertAdjacentHTML('beforeend', '<div style="font-weight:700;color:var(--danger-color);margin-top:12px;">Ошибки переноса (эти папки можно повторить):</div>' + errorHtml);
            }
            document.getElementById('legacyFolderStatus').textContent =
                (paused ? 'Перенос приостановлен. ' : 'Перенос завершён. ') +
                'Успешно: ' + succeeded + ', ошибок: ' + failed + ', обработано: ' + done + ' из ' + ready.length + '.';
            document.getElementById('legacyFolderStatus').style.color = failed ? 'var(--danger-color)' : 'var(--success-color)';
        }
    }

    function pauseLegacyFoldersMigration() {
        if (!migrationRunning) return;
        pauseRequested = true;
        document.getElementById('legacyMigrationPauseBtn').disabled = true;
        document.getElementById('legacyMigrationPauseBtn').textContent = 'Останавливаю после текущей папки…';
    }

    window.openFoldersImportModal = openFoldersImportModal;
    window.closeFoldersImportModal = closeFoldersImportModal;
    window.analyzeLegacyFolders = analyzeLegacyFolders;
    window.applyLegacyManualMatch = applyLegacyManualMatch;
    window.startLegacyFoldersMigration = startLegacyFoldersMigration;
    window.pauseLegacyFoldersMigration = pauseLegacyFoldersMigration;
})();
