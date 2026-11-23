/**
 * Bill of quantities - Selective Rules Import & Export Engine + Modal Controller
 * Supports section-level and item-level (including nested cable sizes & equipment methods)
 * selective import with per-conflict resolution (replace / merge / skip) and selective export
 * to valid partial works_rules.json files.
 */

(function (globalScope) {
  'use strict';

  const SECTION_DEFINITIONS = [
    {
      key: 'Строительные работы',
      label: 'Строительные работы',
      shortLabel: 'Строительные',
      icon: 'bx-hard-hat',
      iconClass: 'text-primary',
      supportsMerge: false,
      childMode: null
    },
    {
      key: 'Монтажные работы',
      label: 'Монтажные работы',
      shortLabel: 'Монтажные',
      icon: 'bx-wrench',
      iconClass: 'text-info',
      supportsMerge: false,
      childMode: null
    },
    {
      key: 'Оборудование',
      label: 'Оборудование',
      shortLabel: 'Оборудование',
      icon: 'bx-cube',
      iconClass: 'text-info',
      supportsMerge: true,
      childMode: 'equipment_methods'
    },
    {
      key: 'Справочник кабелей',
      label: 'Справочник кабелей',
      shortLabel: 'Кабели',
      icon: 'bx-network-chart',
      iconClass: 'text-success',
      supportsMerge: true,
      childMode: 'cable_sizes'
    },
    {
      key: 'Справочник муфт',
      label: 'Справочник муфт',
      shortLabel: 'Муфты',
      icon: 'bx-git-merge',
      iconClass: 'text-warning',
      supportsMerge: false,
      childMode: null
    },
    {
      key: 'Настройки',
      label: 'Настройки расчета',
      shortLabel: 'Настройки',
      icon: 'bx-cog',
      iconClass: 'text-primary',
      supportsMerge: false,
      childMode: null
    }
  ];

  const LEGACY_SECTION_ALIASES = {
    'Кабели': 'Справочник кабелей',
    'Муфты': 'Справочник муфт'
  };

  const SETTINGS_LABELS = {
    'ТипНумерации': 'Тип нумерации',
    'ВерсияGGE': 'Версия GGE',
    'УровеньДоступа': 'Уровень доступа',
    'ПрограммныйКомплекс': 'Программный комплекс',
    'ПлагинGGE': 'Плагин GGE',
    'ОкруглениеРабот': 'Округление работ (знаков)',
    'ОкруглениеМатериалов': 'Округление материалов (знаков)'
  };

  function isPlainObject(val) {
    return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
  }

  function hasOwn(obj, key) {
    return Boolean(obj) && Object.prototype.hasOwnProperty.call(obj, key);
  }

  function deepClone(val) {
    if (val === undefined) return undefined;
    return JSON.parse(JSON.stringify(val));
  }

  function canonicalize(val) {
    if (val === null || val === undefined || typeof val !== 'object') {
      return val;
    }
    if (Array.isArray(val)) {
      return val.map(canonicalize);
    }
    const sorted = {};
    Object.keys(val).sort().forEach((k) => {
      sorted[k] = canonicalize(val[k]);
    });
    return sorted;
  }

  function deepEqual(a, b) {
    if (a === b) return true;
    if (a === null || b === null || a === undefined || b === undefined) return false;
    if (typeof a !== typeof b) return false;
    if (typeof a !== 'object') return false;
    return JSON.stringify(canonicalize(a)) === JSON.stringify(canonicalize(b));
  }

  function localEscapeHtml(str) {
    if (typeof globalScope !== 'undefined' && typeof globalScope.escapeHtml === 'function') {
      return globalScope.escapeHtml(str);
    }
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function pluralizeRu(count, one, few, many) {
    const abs = Math.abs(Number(count) || 0) % 100;
    const mod10 = abs % 10;
    if (abs >= 11 && abs <= 19) return `${count} ${many}`;
    if (mod10 === 1) return `${count} ${one}`;
    if (mod10 >= 2 && mod10 <= 4) return `${count} ${few}`;
    return `${count} ${many}`;
  }

  function getEquipmentWorksKey(equipObj) {
    if (!isPlainObject(equipObj)) return 'Работы';
    if (isPlainObject(equipObj['Работы'])) return 'Работы';
    if (isPlainObject(equipObj['Работы и материалы'])) return 'Работы и материалы';
    return 'Работы';
  }

  function extractObjectWithoutKey(obj, omitKey) {
    const out = {};
    if (!isPlainObject(obj)) return out;
    Object.keys(obj).forEach((k) => {
      if (k !== omitKey) {
        out[k] = deepClone(obj[k]);
      }
    });
    return out;
  }

  function countWorksAndResources(worksListOrMap) {
    let works = 0;
    let materials = 0;
    let equipment = 0;
    let tiers = 0;

    function visitArray(arr) {
      if (!Array.isArray(arr)) return;
      arr.forEach((w) => {
        if (!isPlainObject(w)) return;
        works += 1;
        if (Array.isArray(w['Материалы'])) materials += w['Материалы'].length;
        if (Array.isArray(w['Оборудование'])) equipment += w['Оборудование'].length;
      });
    }

    if (Array.isArray(worksListOrMap)) {
      visitArray(worksListOrMap);
    } else if (isPlainObject(worksListOrMap)) {
      const keys = Object.keys(worksListOrMap);
      tiers = keys.length;
      keys.forEach((k) => visitArray(worksListOrMap[k]));
    }

    return { works, materials, equipment, tiers };
  }

  /**
   * Validates and normalizes an uploaded rules JSON payload (full or partial).
   */
  function validateImportPayload(rawData) {
    if (!isPlainObject(rawData)) {
      throw new Error('Файл должен содержать JSON-объект правил ВОР.');
    }

    const recognizedKeys = new Set(SECTION_DEFINITIONS.map((s) => s.key));
    const normalized = {};
    const unknownKeys = [];

    Object.keys(rawData).forEach((rawKey) => {
      const targetKey = LEGACY_SECTION_ALIASES[rawKey] || rawKey;
      if (!recognizedKeys.has(targetKey)) {
        unknownKeys.push(rawKey);
        return;
      }
      const val = rawData[rawKey];
      if (!isPlainObject(val)) {
        throw new Error(`Раздел «${rawKey}» имеет некорректный формат (ожидается JSON-объект).`);
      }
      if (hasOwn(normalized, targetKey)) {
        normalized[targetKey] = { ...normalized[targetKey], ...deepClone(val) };
      } else {
        normalized[targetKey] = deepClone(val);
      }
    });

    const presentSections = SECTION_DEFINITIONS.filter((def) => hasOwn(normalized, def.key));
    if (presentSections.length === 0) {
      throw new Error('В файле не найдено ни одного распознаваемого раздела правил ВОР.');
    }

    let totalItems = 0;
    presentSections.forEach((def) => {
      totalItems += Object.keys(normalized[def.key]).length;
    });

    if (totalItems === 0) {
      throw new Error('Распознанные разделы в файле пусты — нет позиций для импорта.');
    }

    return {
      valid: true,
      normalized,
      presentSectionKeys: presentSections.map((s) => s.key),
      unknownKeys,
      totalItems
    };
  }

  function getItemDisplayInfo(sectionKey, itemKey, itemVal) {
    if (sectionKey === 'Настройки') {
      const title = SETTINGS_LABELS[itemKey] || itemKey;
      const valText = itemVal === null || itemVal === undefined ? '—' : String(itemVal);
      return {
        title,
        code: itemKey,
        meta: valText,
        searchText: `${title} ${itemKey} ${valText}`.toLowerCase()
      };
    }

    if (sectionKey === 'Справочник кабелей') {
      const groupName = isPlainObject(itemVal) && itemVal['Название'] ? String(itemVal['Название']) : (itemKey || 'Без названия');
      const symbolLabel = itemKey === '' ? 'без знака' : itemKey;
      const category = isPlainObject(itemVal) && itemVal['Категория'] ? String(itemVal['Категория']) : '';
      const sizesCount = isPlainObject(itemVal) && isPlainObject(itemVal['Тип']) ? Object.keys(itemVal['Тип']).length : 0;
      const metaParts = [pluralizeRu(sizesCount, 'типоразмер', 'типоразмера', 'типоразмеров')];
      if (category) metaParts.unshift(category);
      const sizeKeys = isPlainObject(itemVal) && isPlainObject(itemVal['Тип']) ? Object.keys(itemVal['Тип']).join(' ') : '';
      return {
        title: groupName,
        code: symbolLabel,
        meta: metaParts.join(' · '),
        searchText: `${groupName} ${itemKey} ${symbolLabel} ${category} ${sizeKeys}`.toLowerCase()
      };
    }

    if (sectionKey === 'Справочник муфт') {
      const maxCores = isPlainObject(itemVal) && itemVal['МаксЖил'] !== undefined ? `до ${itemVal['МаксЖил']} жил` : '';
      const unit = isPlainObject(itemVal) && itemVal['Единицы измерения'] ? String(itemVal['Единицы измерения']) : '';
      const fullName = isPlainObject(itemVal) && itemVal['Полное наименование'] ? String(itemVal['Полное наименование']) : '';
      const metaParts = [maxCores, unit, itemVal && itemVal['Оптическая'] ? 'ВОЛС' : ''].filter(Boolean);
      return {
        title: itemKey,
        code: '',
        meta: metaParts.join(' · ') || fullName,
        searchText: `${itemKey} ${fullName} ${maxCores}`.toLowerCase()
      };
    }

    if (sectionKey === 'Оборудование') {
      const worksKey = getEquipmentWorksKey(itemVal);
      const methodsObj = isPlainObject(itemVal) && isPlainObject(itemVal[worksKey]) ? itemVal[worksKey] : {};
      const methodKeys = Object.keys(methodsObj);
      const counts = countWorksAndResources(methodsObj);
      const metaParts = [
        pluralizeRu(methodKeys.length, 'способ монтажа', 'способа монтажа', 'способов монтажа'),
        pluralizeRu(counts.works, 'работа', 'работы', 'работ')
      ];
      if (counts.materials > 0) {
        metaParts.push(pluralizeRu(counts.materials, 'материал', 'материала', 'материалов'));
      }
      return {
        title: itemKey,
        code: '',
        meta: metaParts.join(' · '),
        searchText: `${itemKey} ${methodKeys.join(' ')}`.toLowerCase()
      };
    }

    if (sectionKey === 'Монтажные работы') {
      const ruleType = isPlainObject(itemVal) && itemVal['ТипПравила'] ? String(itemVal['ТипПравила']) : 'кабель';
      const worksRaw = isPlainObject(itemVal) ? (itemVal['Работы и материалы'] || itemVal['Работы']) : null;
      const counts = countWorksAndResources(worksRaw);
      const metaParts = [ruleType];
      if (counts.tiers > 0) {
        metaParts.push(pluralizeRu(counts.tiers, 'ветка', 'ветки', 'веток'));
      }
      metaParts.push(pluralizeRu(counts.works, 'работа', 'работы', 'работ'));
      if (counts.materials > 0) {
        metaParts.push(pluralizeRu(counts.materials, 'материал', 'материала', 'материалов'));
      }
      const templateStr = isPlainObject(itemVal) && itemVal['Шаблон'] ? String(itemVal['Шаблон']) : '';
      return {
        title: itemKey,
        code: '',
        meta: metaParts.join(' · '),
        searchText: `${itemKey} ${ruleType} ${templateStr}`.toLowerCase()
      };
    }

    // Строительные работы (и прочие)
    const worksRaw = isPlainObject(itemVal) ? (itemVal['Работы и материалы'] || itemVal['Работы']) : null;
    const counts = countWorksAndResources(worksRaw);
    const metaParts = [pluralizeRu(counts.works, 'работа', 'работы', 'работ')];
    if (counts.materials > 0) {
      metaParts.push(pluralizeRu(counts.materials, 'материал', 'материала', 'материалов'));
    }
    if (counts.equipment > 0) {
      metaParts.push(pluralizeRu(counts.equipment, 'обор.', 'обор.', 'обор.'));
    }
    return {
      title: itemKey,
      code: '',
      meta: metaParts.join(' · '),
      searchText: `${itemKey}`.toLowerCase()
    };
  }

  function getChildDisplayInfo(childMode, childKey, childVal) {
    if (childMode === 'cable_sizes') {
      const parts = [];
      if (isPlainObject(childVal)) {
        if (childVal['Строительная длина'] !== undefined) parts.push(`L=${childVal['Строительная длина']} м`);
        if (childVal['Вес'] !== undefined) parts.push(`${childVal['Вес']} кг/м`);
        if (childVal['Муфта']) parts.push(`муфта: ${childVal['Муфта']}`);
      }
      const fullDesc = isPlainObject(childVal) && childVal['Полное описание'] ? String(childVal['Полное описание']) : '';
      return {
        title: childKey,
        meta: parts.join(' · ') || 'Параметры типоразмера',
        searchText: `${childKey} ${parts.join(' ')} ${fullDesc}`.toLowerCase()
      };
    }

    if (childMode === 'equipment_methods') {
      const counts = countWorksAndResources(Array.isArray(childVal) ? childVal : []);
      const parts = [pluralizeRu(counts.works, 'работа', 'работы', 'работ')];
      if (counts.materials > 0) {
        parts.push(pluralizeRu(counts.materials, 'материал', 'материала', 'материалов'));
      }
      if (counts.equipment > 0) {
        parts.push(pluralizeRu(counts.equipment, 'позиция обор.', 'позиции обор.', 'позиций обор.'));
      }
      return {
        title: childKey,
        meta: parts.join(' · '),
        searchText: `${childKey}`.toLowerCase()
      };
    }

    return {
      title: childKey,
      meta: '',
      searchText: String(childKey).toLowerCase()
    };
  }

  function buildItemDiffSummary(sectionKey, currentVal, incomingVal) {
    const rows = [];

    if (sectionKey === 'Настройки') {
      rows.push({
        field: 'Значение',
        before: currentVal === undefined ? '—' : String(currentVal),
        after: incomingVal === undefined ? '—' : String(incomingVal)
      });
      return rows;
    }

    if (sectionKey === 'Справочник муфт' && isPlainObject(currentVal) && isPlainObject(incomingVal)) {
      const keys = Array.from(new Set([...Object.keys(currentVal), ...Object.keys(incomingVal)]));
      keys.forEach((k) => {
        if (!deepEqual(currentVal[k], incomingVal[k])) {
          rows.push({
            field: k,
            before: currentVal[k] === undefined ? '—' : String(currentVal[k]),
            after: incomingVal[k] === undefined ? '—' : String(incomingVal[k])
          });
        }
      });
      return rows;
    }

    if (sectionKey === 'Справочник кабелей' && isPlainObject(currentVal) && isPlainObject(incomingVal)) {
      const metaKeys = Array.from(new Set([...Object.keys(currentVal), ...Object.keys(incomingVal)])).filter((k) => k !== 'Тип');
      metaKeys.forEach((k) => {
        if (!deepEqual(currentVal[k], incomingVal[k])) {
          rows.push({
            field: k,
            before: currentVal[k] === undefined ? '—' : String(currentVal[k]),
            after: incomingVal[k] === undefined ? '—' : String(incomingVal[k])
          });
        }
      });
      const curSizes = isPlainObject(currentVal['Тип']) ? currentVal['Тип'] : {};
      const incSizes = isPlainObject(incomingVal['Тип']) ? incomingVal['Тип'] : {};
      let added = 0;
      let changed = 0;
      let localOnly = 0;
      Object.keys(incSizes).forEach((sk) => {
        if (!hasOwn(curSizes, sk)) added += 1;
        else if (!deepEqual(curSizes[sk], incSizes[sk])) changed += 1;
      });
      Object.keys(curSizes).forEach((sk) => {
        if (!hasOwn(incSizes, sk)) localOnly += 1;
      });
      rows.push({
        field: 'Типоразмеры (Тип)',
        before: pluralizeRu(Object.keys(curSizes).length, 'типоразмер', 'типоразмера', 'типоразмеров'),
        after: `+${added} новых, ${changed} изм., ${localOnly} только локальных`
      });
      return rows;
    }

    if (sectionKey === 'Оборудование' && isPlainObject(currentVal) && isPlainObject(incomingVal)) {
      const curKey = getEquipmentWorksKey(currentVal);
      const incKey = getEquipmentWorksKey(incomingVal);
      const curMethods = isPlainObject(currentVal[curKey]) ? currentVal[curKey] : {};
      const incMethods = isPlainObject(incomingVal[incKey]) ? incomingVal[incKey] : {};
      let added = 0;
      let changed = 0;
      let localOnly = 0;
      Object.keys(incMethods).forEach((mk) => {
        if (!hasOwn(curMethods, mk)) added += 1;
        else if (!deepEqual(curMethods[mk], incMethods[mk])) changed += 1;
      });
      Object.keys(curMethods).forEach((mk) => {
        if (!hasOwn(incMethods, mk)) localOnly += 1;
      });
      rows.push({
        field: 'Способы монтажа',
        before: pluralizeRu(Object.keys(curMethods).length, 'способ', 'способа', 'способов'),
        after: `+${added} новых, ${changed} изм., ${localOnly} только локальных`
      });
      return rows;
    }

    if ((sectionKey === 'Строительные работы' || sectionKey === 'Монтажные работы') && isPlainObject(currentVal) && isPlainObject(incomingVal)) {
      if (currentVal['ТипПравила'] !== incomingVal['ТипПравила']) {
        rows.push({
          field: 'Тип правила',
          before: String(currentVal['ТипПравила'] || '—'),
          after: String(incomingVal['ТипПравила'] || '—')
        });
      }
      if (currentVal['Шаблон'] !== incomingVal['Шаблон']) {
        rows.push({
          field: 'Шаблон',
          before: String(currentVal['Шаблон'] || '—'),
          after: String(incomingVal['Шаблон'] || '—')
        });
      }
      const curW = currentVal['Работы и материалы'] || currentVal['Работы'];
      const incW = incomingVal['Работы и материалы'] || incomingVal['Работы'];
      const curC = countWorksAndResources(curW);
      const incC = countWorksAndResources(incW);
      rows.push({
        field: 'Состав работ',
        before: `${pluralizeRu(curC.works, 'работа', 'работы', 'работ')}, ${pluralizeRu(curC.materials, 'материал', 'материала', 'материалов')}`,
        after: `${pluralizeRu(incC.works, 'работа', 'работы', 'работ')}, ${pluralizeRu(incC.materials, 'материал', 'материала', 'материалов')}`
      });
      if (isPlainObject(curW) || isPlainObject(incW)) {
        const curKeys = isPlainObject(curW) ? Object.keys(curW) : [];
        const incKeys = isPlainObject(incW) ? Object.keys(incW) : [];
        if (curKeys.join(', ') !== incKeys.join(', ')) {
          rows.push({
            field: 'Ветки / категории',
            before: curKeys.join(', ') || '—',
            after: incKeys.join(', ') || '—'
          });
        }
      }
      return rows;
    }

    rows.push({
      field: 'Содержимое',
      before: 'Отличается от файла',
      after: 'Обновлённая структура из файла'
    });
    return rows;
  }

  function buildChildDiffSummary(childMode, currentVal, incomingVal) {
    const rows = [];
    if (childMode === 'cable_sizes' && isPlainObject(currentVal) && isPlainObject(incomingVal)) {
      const keys = Array.from(new Set([...Object.keys(currentVal), ...Object.keys(incomingVal)]));
      keys.forEach((k) => {
        if (!deepEqual(currentVal[k], incomingVal[k])) {
          rows.push({
            field: k,
            before: currentVal[k] === undefined ? '—' : String(currentVal[k]),
            after: incomingVal[k] === undefined ? '—' : String(incomingVal[k])
          });
        }
      });
      return rows;
    }

    if (childMode === 'equipment_methods') {
      const curC = countWorksAndResources(Array.isArray(currentVal) ? currentVal : []);
      const incC = countWorksAndResources(Array.isArray(incomingVal) ? incomingVal : []);
      rows.push({
        field: 'Сметные позиции',
        before: `${pluralizeRu(curC.works, 'работа', 'работы', 'работ')}, ${pluralizeRu(curC.materials, 'материал', 'материала', 'материалов')}`,
        after: `${pluralizeRu(incC.works, 'работа', 'работы', 'работ')}, ${pluralizeRu(incC.materials, 'материал', 'материала', 'материалов')}`
      });
      return rows;
    }

    return rows;
  }

  /**
   * Builds interactive import model comparing incoming rules against current rules.
   */
  function buildImportModel(currentRules, incomingRulesRaw, fileName = 'works_rules.json') {
    const validated = validateImportPayload(incomingRulesRaw);
    const incomingRules = validated.normalized;
    const current = isPlainObject(currentRules) ? currentRules : {};

    const sections = [];

    SECTION_DEFINITIONS.forEach((def) => {
      if (!hasOwn(incomingRules, def.key)) return;
      const incomingSec = incomingRules[def.key];
      const currentSec = isPlainObject(current[def.key]) ? current[def.key] : {};
      const itemKeys = Object.keys(incomingSec);
      if (itemKeys.length === 0) return;

      const items = itemKeys.map((itemKey) => {
        const incomingVal = deepClone(incomingSec[itemKey]);
        const exists = hasOwn(currentSec, itemKey);
        const currentVal = exists ? deepClone(currentSec[itemKey]) : undefined;
        const identical = exists && deepEqual(currentVal, incomingVal);
        const status = !exists ? 'new' : (identical ? 'unchanged' : 'conflict');
        const info = getItemDisplayInfo(def.key, itemKey, incomingVal);

        let children = null;
        let metaChanged = false;
        let localOnlyChildCount = 0;

        if (def.childMode === 'cable_sizes' && isPlainObject(incomingVal)) {
          const incSizes = isPlainObject(incomingVal['Тип']) ? incomingVal['Тип'] : {};
          const curSizes = exists && isPlainObject(currentVal) && isPlainObject(currentVal['Тип']) ? currentVal['Тип'] : {};
          const incMeta = extractObjectWithoutKey(incomingVal, 'Тип');
          const curMeta = exists && isPlainObject(currentVal) ? extractObjectWithoutKey(currentVal, 'Тип') : {};
          metaChanged = exists && !deepEqual(curMeta, incMeta);

          Object.keys(curSizes).forEach((ck) => {
            if (!hasOwn(incSizes, ck)) localOnlyChildCount += 1;
          });

          const sizeKeys = Object.keys(incSizes);
          if (sizeKeys.length > 0) {
            children = sizeKeys.map((sk) => {
              const incChild = deepClone(incSizes[sk]);
              const childExists = exists && hasOwn(curSizes, sk);
              const curChild = childExists ? deepClone(curSizes[sk]) : undefined;
              const childIdentical = childExists && deepEqual(curChild, incChild);
              const childStatus = !childExists ? 'new' : (childIdentical ? 'unchanged' : 'conflict');
              const childInfo = getChildDisplayInfo('cable_sizes', sk, incChild);
              return {
                key: sk,
                title: childInfo.title,
                meta: childInfo.meta,
                searchText: childInfo.searchText,
                status: childStatus,
                selected: childStatus !== 'unchanged',
                action: childStatus === 'new' ? 'add' : (childStatus === 'conflict' ? 'replace' : 'skip'),
                currentVal: curChild,
                incomingVal: incChild,
                diff: childStatus === 'conflict' ? buildChildDiffSummary('cable_sizes', curChild, incChild) : [],
                diffExpanded: false
              };
            });
          }
        } else if (def.childMode === 'equipment_methods' && isPlainObject(incomingVal)) {
          const incWorksKey = getEquipmentWorksKey(incomingVal);
          const curWorksKey = exists && isPlainObject(currentVal) ? getEquipmentWorksKey(currentVal) : 'Работы';
          const incMethods = isPlainObject(incomingVal[incWorksKey]) ? incomingVal[incWorksKey] : {};
          const curMethods = exists && isPlainObject(currentVal) && isPlainObject(currentVal[curWorksKey]) ? currentVal[curWorksKey] : {};
          const incMeta = extractObjectWithoutKey(incomingVal, incWorksKey);
          const curMeta = exists && isPlainObject(currentVal) ? extractObjectWithoutKey(currentVal, curWorksKey) : {};
          metaChanged = exists && !deepEqual(curMeta, incMeta);

          Object.keys(curMethods).forEach((ck) => {
            if (!hasOwn(incMethods, ck)) localOnlyChildCount += 1;
          });

          const methodKeys = Object.keys(incMethods);
          if (methodKeys.length > 0) {
            children = methodKeys.map((mk) => {
              const incChild = deepClone(incMethods[mk]);
              const childExists = exists && hasOwn(curMethods, mk);
              const curChild = childExists ? deepClone(curMethods[mk]) : undefined;
              const childIdentical = childExists && deepEqual(curChild, incChild);
              const childStatus = !childExists ? 'new' : (childIdentical ? 'unchanged' : 'conflict');
              const childInfo = getChildDisplayInfo('equipment_methods', mk, incChild);
              return {
                key: mk,
                title: childInfo.title,
                meta: childInfo.meta,
                searchText: childInfo.searchText,
                status: childStatus,
                selected: childStatus !== 'unchanged',
                action: childStatus === 'new' ? 'add' : (childStatus === 'conflict' ? 'replace' : 'skip'),
                currentVal: curChild,
                incomingVal: incChild,
                diff: childStatus === 'conflict' ? buildChildDiffSummary('equipment_methods', curChild, incChild) : [],
                diffExpanded: false
              };
            });
          }
        }

        const supportsMerge = Boolean(def.supportsMerge && children && children.length > 0);
        let defaultAction = 'skip';
        let defaultSelected = false;

        if (status === 'new') {
          defaultAction = 'add';
          defaultSelected = true;
        } else if (status === 'conflict') {
          if (supportsMerge) {
            const hasActionableChild = children.some((c) => c.status !== 'unchanged');
            if (hasActionableChild || metaChanged) {
              defaultAction = 'merge';
              defaultSelected = true;
            } else {
              // Only local-only children differ -> nothing incoming to add/update in merge mode,
              // keep merge unchecked unless user explicitly chooses replace.
              defaultAction = 'skip';
              defaultSelected = false;
            }
          } else {
            defaultAction = 'replace';
            defaultSelected = true;
          }
        }

        return {
          key: itemKey,
          title: info.title,
          code: info.code,
          meta: info.meta,
          searchText: info.searchText,
          status,
          selected: defaultSelected,
          action: defaultAction,
          supportsMerge,
          metaChanged,
          localOnlyChildCount,
          currentVal,
          incomingVal,
          children,
          expanded: false,
          diffExpanded: false,
          diff: status === 'conflict' ? buildItemDiffSummary(def.key, currentVal, incomingVal) : []
        };
      });

      sections.push({
        key: def.key,
        label: def.label,
        shortLabel: def.shortLabel,
        icon: def.icon,
        iconClass: def.iconClass,
        supportsMerge: def.supportsMerge,
        childMode: def.childMode,
        items
      });
    });

    return {
      mode: 'import',
      fileName,
      unknownKeys: validated.unknownKeys,
      sections
    };
  }

  /**
   * Builds interactive export model from current ruleset (starts unchecked for quick selective pick).
   */
  function buildExportModel(currentRules) {
    const current = isPlainObject(currentRules) ? currentRules : {};
    const sections = [];

    SECTION_DEFINITIONS.forEach((def) => {
      const secObj = isPlainObject(current[def.key]) ? current[def.key] : {};
      const itemKeys = Object.keys(secObj);

      const items = itemKeys.map((itemKey) => {
        const val = deepClone(secObj[itemKey]);
        const info = getItemDisplayInfo(def.key, itemKey, val);
        let children = null;

        if (def.childMode === 'cable_sizes' && isPlainObject(val) && isPlainObject(val['Тип'])) {
          const sizeKeys = Object.keys(val['Тип']);
          if (sizeKeys.length > 0) {
            children = sizeKeys.map((sk) => {
              const childInfo = getChildDisplayInfo('cable_sizes', sk, val['Тип'][sk]);
              return {
                key: sk,
                title: childInfo.title,
                meta: childInfo.meta,
                searchText: childInfo.searchText,
                status: 'export',
                selected: false,
                action: 'export',
                incomingVal: deepClone(val['Тип'][sk])
              };
            });
          }
        } else if (def.childMode === 'equipment_methods' && isPlainObject(val)) {
          const worksKey = getEquipmentWorksKey(val);
          const methodsObj = isPlainObject(val[worksKey]) ? val[worksKey] : {};
          const methodKeys = Object.keys(methodsObj);
          if (methodKeys.length > 0) {
            children = methodKeys.map((mk) => {
              const childInfo = getChildDisplayInfo('equipment_methods', mk, methodsObj[mk]);
              return {
                key: mk,
                title: childInfo.title,
                meta: childInfo.meta,
                searchText: childInfo.searchText,
                status: 'export',
                selected: false,
                action: 'export',
                incomingVal: deepClone(methodsObj[mk])
              };
            });
          }
        }

        return {
          key: itemKey,
          title: info.title,
          code: info.code,
          meta: info.meta,
          searchText: info.searchText,
          status: 'export',
          selected: false,
          action: 'export',
          supportsMerge: false,
          incomingVal: val,
          children,
          expanded: false
        };
      });

      sections.push({
        key: def.key,
        label: def.label,
        shortLabel: def.shortLabel,
        icon: def.icon,
        iconClass: def.iconClass,
        supportsMerge: false,
        childMode: def.childMode,
        items
      });
    });

    return {
      mode: 'export',
      sections
    };
  }

  /**
   * Determines whether an item has an effective action in import or export mode.
   */
  function isItemEffectivelySelected(mode, item) {
    if (mode === 'export') {
      if (item.children && item.children.length > 0) {
        return item.children.some((c) => c.selected);
      }
      return Boolean(item.selected);
    }

    // Import mode
    if (!item.selected || item.action === 'skip') return false;
    if (item.children && item.children.length > 0) {
      const anyChildActive = item.children.some((c) => c.selected && c.action !== 'skip');
      if (item.action === 'merge') {
        return anyChildActive || Boolean(item.metaChanged);
      }
      if (item.action === 'add') {
        return anyChildActive;
      }
      if (item.action === 'replace') {
        return anyChildActive || Boolean(item.metaChanged) || item.localOnlyChildCount > 0;
      }
    }
    return true;
  }

  function getItemCheckboxState(mode, item) {
    if (!item.children || item.children.length === 0) {
      const active = isItemEffectivelySelected(mode, item);
      return { checked: active, indeterminate: false };
    }

    if (mode === 'export') {
      const selCount = item.children.filter((c) => c.selected).length;
      if (selCount === 0) return { checked: false, indeterminate: false };
      if (selCount === item.children.length) return { checked: true, indeterminate: false };
      return { checked: false, indeterminate: true };
    }

    // Import mode with children
    if (!item.selected || item.action === 'skip') {
      return { checked: false, indeterminate: false };
    }
    const selCount = item.children.filter((c) => c.selected && c.action !== 'skip').length;
    if (selCount === 0) {
      return { checked: Boolean(item.metaChanged || (item.action === 'replace' && item.localOnlyChildCount > 0)), indeterminate: false };
    }
    if (selCount === item.children.length) {
      return { checked: true, indeterminate: false };
    }
    return { checked: false, indeterminate: true };
  }

  function computeModelStats(model) {
    let totalItems = 0;
    let selectedItems = 0;
    let selectedChildren = 0;
    let newCount = 0;
    let conflictCount = 0;
    let unchangedCount = 0;
    let compositeConflictCount = 0;

    let toAdd = 0;
    let toReplace = 0;
    let toMerge = 0;
    let toSkip = 0;
    let activeSectionsCount = 0;

    const perSection = model.sections.map((sec) => {
      let secTotal = sec.items.length;
      let secSelected = 0;
      let secConflicts = 0;
      let secNew = 0;
      let secUnchanged = 0;
      let secAnyPartial = false;

      sec.items.forEach((item) => {
        totalItems += 1;
        if (item.status === 'new') {
          newCount += 1;
          secNew += 1;
        } else if (item.status === 'conflict') {
          conflictCount += 1;
          secConflicts += 1;
          if (item.supportsMerge) compositeConflictCount += 1;
        } else if (item.status === 'unchanged') {
          unchangedCount += 1;
          secUnchanged += 1;
        }

        const effective = isItemEffectivelySelected(model.mode, item);
        const cbState = getItemCheckboxState(model.mode, item);
        if (cbState.indeterminate) secAnyPartial = true;

        if (effective) {
          selectedItems += 1;
          secSelected += 1;
          if (item.children && item.children.length > 0) {
            selectedChildren += item.children.filter((c) => c.selected && (model.mode === 'export' || c.action !== 'skip')).length;
          }
          if (model.mode === 'import') {
            if (item.action === 'add') toAdd += 1;
            else if (item.action === 'replace') toReplace += 1;
            else if (item.action === 'merge') toMerge += 1;
          }
        } else if (model.mode === 'import' && item.status !== 'unchanged') {
          toSkip += 1;
        }
      });

      if (secSelected > 0) activeSectionsCount += 1;

      const secChecked = secTotal > 0 && secSelected === secTotal && !secAnyPartial;
      const secIndeterminate = !secChecked && (secSelected > 0 || secAnyPartial);

      return {
        key: sec.key,
        total: secTotal,
        selected: secSelected,
        conflicts: secConflicts,
        newCount: secNew,
        unchangedCount: secUnchanged,
        checked: secChecked,
        indeterminate: secIndeterminate
      };
    });

    return {
      totalItems,
      selectedItems,
      selectedChildren,
      newCount,
      conflictCount,
      unchangedCount,
      compositeConflictCount,
      toAdd,
      toReplace,
      toMerge,
      toSkip,
      totalApplied: toAdd + toReplace + toMerge,
      activeSectionsCount,
      perSection
    };
  }

  /**
   * Pure immutable merge: applies selected items from importModel onto currentRules.
   */
  function applyImportModel(currentRules, importModel) {
    const result = isPlainObject(currentRules) ? deepClone(currentRules) : {};
    let added = 0;
    let replaced = 0;
    let merged = 0;
    let skipped = 0;
    let childItemsApplied = 0;
    const sectionsTouched = [];

    importModel.sections.forEach((sec) => {
      let sectionModified = false;

      sec.items.forEach((item) => {
        if (!isItemEffectivelySelected('import', item)) {
          if (item.status !== 'unchanged') skipped += 1;
          return;
        }

        if (!isPlainObject(result[sec.key])) {
          result[sec.key] = {};
        }

        if (sec.childMode === 'cable_sizes' && item.children && item.children.length > 0) {
          const activeChildren = item.children.filter((c) => c.selected && c.action !== 'skip');
          if (item.action === 'add') {
            const newGroup = extractObjectWithoutKey(item.incomingVal, 'Тип');
            newGroup['Тип'] = {};
            activeChildren.forEach((c) => {
              newGroup['Тип'][c.key] = deepClone(c.incomingVal);
              childItemsApplied += 1;
            });
            result[sec.key][item.key] = newGroup;
            added += 1;
            sectionModified = true;
          } else if (item.action === 'replace') {
            const nextGroup = extractObjectWithoutKey(item.incomingVal, 'Тип');
            nextGroup['Тип'] = {};
            activeChildren.forEach((c) => {
              nextGroup['Тип'][c.key] = deepClone(c.incomingVal);
              childItemsApplied += 1;
            });
            result[sec.key][item.key] = nextGroup;
            replaced += 1;
            sectionModified = true;
          } else if (item.action === 'merge') {
            const baseGroup = isPlainObject(result[sec.key][item.key])
              ? deepClone(result[sec.key][item.key])
              : extractObjectWithoutKey(item.incomingVal, 'Тип');
            if (item.metaChanged) {
              const incMeta = extractObjectWithoutKey(item.incomingVal, 'Тип');
              Object.keys(incMeta).forEach((mk) => {
                baseGroup[mk] = deepClone(incMeta[mk]);
              });
            }
            if (!isPlainObject(baseGroup['Тип'])) {
              baseGroup['Тип'] = {};
            }
            activeChildren.forEach((c) => {
              baseGroup['Тип'][c.key] = deepClone(c.incomingVal);
              childItemsApplied += 1;
            });
            result[sec.key][item.key] = baseGroup;
            merged += 1;
            sectionModified = true;
          }
          return;
        }

        if (sec.childMode === 'equipment_methods' && item.children && item.children.length > 0) {
          const activeChildren = item.children.filter((c) => c.selected && c.action !== 'skip');
          const incWorksKey = getEquipmentWorksKey(item.incomingVal);
          if (item.action === 'add' || item.action === 'replace') {
            const nextEquip = extractObjectWithoutKey(item.incomingVal, incWorksKey);
            nextEquip[incWorksKey] = {};
            activeChildren.forEach((c) => {
              nextEquip[incWorksKey][c.key] = deepClone(c.incomingVal);
              childItemsApplied += 1;
            });
            result[sec.key][item.key] = nextEquip;
            if (item.action === 'add') added += 1;
            else replaced += 1;
            sectionModified = true;
          } else if (item.action === 'merge') {
            const baseEquip = isPlainObject(result[sec.key][item.key])
              ? deepClone(result[sec.key][item.key])
              : {};
            const baseWorksKey = getEquipmentWorksKey(baseEquip);
            if (item.metaChanged) {
              const incMeta = extractObjectWithoutKey(item.incomingVal, incWorksKey);
              Object.keys(incMeta).forEach((mk) => {
                baseEquip[mk] = deepClone(incMeta[mk]);
              });
            }
            if (!isPlainObject(baseEquip[baseWorksKey])) {
              baseEquip[baseWorksKey] = {};
            }
            activeChildren.forEach((c) => {
              baseEquip[baseWorksKey][c.key] = deepClone(c.incomingVal);
              childItemsApplied += 1;
            });
            result[sec.key][item.key] = baseEquip;
            merged += 1;
            sectionModified = true;
          }
          return;
        }

        // Standard leaf item (construction, installation, coupling, settings, or empty composite)
        result[sec.key][item.key] = deepClone(item.incomingVal);
        if (item.action === 'add') added += 1;
        else replaced += 1;
        sectionModified = true;
      });

      if (sectionModified) {
        sectionsTouched.push(sec.key);
      }
    });

    return {
      rules: result,
      summary: {
        added,
        replaced,
        merged,
        skipped,
        childItemsApplied,
        totalApplied: added + replaced + merged,
        sectionsTouched
      }
    };
  }

  /**
   * Pure builder: constructs a clean partial works_rules.json from exportModel selection.
   */
  function buildPartialExportJson(currentRules, exportModel) {
    const source = isPlainObject(currentRules) ? currentRules : {};
    const partial = {};
    let sectionsCount = 0;
    let itemsCount = 0;
    let childrenCount = 0;

    exportModel.sections.forEach((sec) => {
      const srcSec = isPlainObject(source[sec.key]) ? source[sec.key] : {};
      const outSec = {};
      let secCount = 0;

      sec.items.forEach((item) => {
        if (!isItemEffectivelySelected('export', item)) return;
        if (!hasOwn(srcSec, item.key)) return;
        const srcVal = srcSec[item.key];

        if (sec.childMode === 'cable_sizes' && item.children && item.children.length > 0 && isPlainObject(srcVal)) {
          const pickedSizes = item.children.filter((c) => c.selected);
          if (pickedSizes.length === 0) return;
          const outGroup = extractObjectWithoutKey(srcVal, 'Тип');
          outGroup['Тип'] = {};
          pickedSizes.forEach((c) => {
            if (isPlainObject(srcVal['Тип']) && hasOwn(srcVal['Тип'], c.key)) {
              outGroup['Тип'][c.key] = deepClone(srcVal['Тип'][c.key]);
              childrenCount += 1;
            }
          });
          outSec[item.key] = outGroup;
          secCount += 1;
          itemsCount += 1;
          return;
        }

        if (sec.childMode === 'equipment_methods' && item.children && item.children.length > 0 && isPlainObject(srcVal)) {
          const pickedMethods = item.children.filter((c) => c.selected);
          if (pickedMethods.length === 0) return;
          const worksKey = getEquipmentWorksKey(srcVal);
          const outEquip = extractObjectWithoutKey(srcVal, worksKey);
          outEquip[worksKey] = {};
          pickedMethods.forEach((c) => {
            if (isPlainObject(srcVal[worksKey]) && hasOwn(srcVal[worksKey], c.key)) {
              outEquip[worksKey][c.key] = deepClone(srcVal[worksKey][c.key]);
              childrenCount += 1;
            }
          });
          outSec[item.key] = outEquip;
          secCount += 1;
          itemsCount += 1;
          return;
        }

        outSec[item.key] = deepClone(srcVal);
        secCount += 1;
        itemsCount += 1;
      });

      if (secCount > 0) {
        partial[sec.key] = outSec;
        sectionsCount += 1;
      }
    });

    return {
      data: partial,
      summary: {
        sectionsCount,
        itemsCount,
        childrenCount
      }
    };
  }

  function sanitizeExportFilename(rawName) {
    const cleaned = String(rawName || '')
      .trim()
      .replace(/[\/\\:*?"<>|]+/g, '_')
      .replace(/^\.+/, '');
    if (!cleaned) return 'works_rules_part.json';
    return cleaned.toLowerCase().endsWith('.json') ? cleaned : `${cleaned}.json`;
  }

  // ==========================================================================
  // MODAL UI CONTROLLER (Browser Only)
  // ==========================================================================

  const uiState = {
    model: null,
    currentRules: null,
    activeSectionIdx: 0,
    searchQuery: '',
    statusFilter: 'all', // import: 'all'|'new'|'conflict'|'unchanged'; export: 'all'|'selected'
    onApply: null,
    onExport: null,
    initialized: false
  };

  function getEl(id) {
    return typeof document !== 'undefined' ? document.getElementById(id) : null;
  }

  function itemMatchesFilters(mode, item, query, statusFilter) {
    if (mode === 'import') {
      if (statusFilter === 'new' && item.status !== 'new') {
        const hasNewChild = item.children && item.children.some((c) => c.status === 'new');
        if (!hasNewChild) return false;
      } else if (statusFilter === 'conflict' && item.status !== 'conflict') {
        return false;
      } else if (statusFilter === 'unchanged' && item.status !== 'unchanged') {
        return false;
      }
    } else if (mode === 'export') {
      if (statusFilter === 'selected' && !isItemEffectivelySelected('export', item)) {
        return false;
      }
    }

    if (query) {
      const q = query.toLowerCase();
      if (item.searchText && item.searchText.includes(q)) return true;
      if (item.children && item.children.some((c) => c.searchText && c.searchText.includes(q))) return true;
      return false;
    }

    return true;
  }

  function childMatchesQuery(child, query) {
    if (!query) return true;
    return Boolean(child.searchText && child.searchText.includes(query.toLowerCase()));
  }

  function setItemAction(item, nextAction) {
    if (nextAction === 'skip') {
      item.action = 'skip';
      item.selected = false;
      if (item.children) {
        item.children.forEach((c) => {
          c.selected = false;
          c.action = 'skip';
        });
      }
      return;
    }

    item.action = nextAction;
    item.selected = true;

    if (item.children && item.children.length > 0) {
      const anySelected = item.children.some((c) => c.selected && c.action !== 'skip');
      if (!anySelected) {
        // Auto-select actionable children (or all if user forced replace)
        const hasActionable = item.children.some((c) => c.status !== 'unchanged');
        item.children.forEach((c) => {
          if (nextAction === 'replace') {
            c.selected = true;
            c.action = c.status === 'new' ? 'add' : 'replace';
          } else if (hasActionable) {
            if (c.status !== 'unchanged') {
              c.selected = true;
              c.action = c.status === 'new' ? 'add' : 'replace';
            }
          } else {
            c.selected = true;
            c.action = 'replace';
          }
        });
      } else if (nextAction === 'replace') {
        // In replace mode, ensure all children from file are checked so nothing from the incoming group is accidentally lost
        item.children.forEach((c) => {
          c.selected = true;
          c.action = c.status === 'new' ? 'add' : 'replace';
        });
      }
    }
  }

  function toggleItemSelection(mode, item, checked) {
    if (mode === 'export') {
      item.selected = checked;
      if (item.children) {
        item.children.forEach((c) => {
          c.selected = checked;
        });
      }
      return;
    }

    // Import mode
    if (!checked) {
      setItemAction(item, 'skip');
      return;
    }

    if (item.status === 'new') {
      item.selected = true;
      item.action = 'add';
      if (item.children) {
        item.children.forEach((c) => {
          c.selected = true;
          c.action = 'add';
        });
      }
    } else if (item.status === 'conflict') {
      const targetAction = item.supportsMerge ? 'merge' : 'replace';
      setItemAction(item, targetAction);
    } else {
      // Unchanged item explicitly toggled on -> allow overwrite
      item.selected = true;
      item.action = 'replace';
      if (item.children) {
        item.children.forEach((c) => {
          c.selected = true;
          c.action = 'replace';
        });
      }
    }
  }

  function syncParentAfterChildChange(mode, item) {
    if (!item.children || item.children.length === 0) return;

    if (mode === 'export') {
      item.selected = item.children.some((c) => c.selected);
      return;
    }

    const activeChildren = item.children.filter((c) => c.selected && c.action !== 'skip');
    if (activeChildren.length === 0) {
      if (!item.metaChanged) {
        item.selected = false;
        item.action = 'skip';
      }
    } else {
      item.selected = true;
      if (item.action === 'skip') {
        item.action = item.status === 'new' ? 'add' : (item.supportsMerge ? 'merge' : 'replace');
      }
    }
  }

  function toggleSectionSelection(sec, checked) {
    const mode = uiState.model.mode;
    sec.items.forEach((item) => {
      if (mode === 'import' && checked && item.status === 'unchanged') {
        // Checking a section in import mode selects new & conflict items, not identical ones
        return;
      }
      toggleItemSelection(mode, item, checked);
    });
  }

  function applyBulkConflictAction(targetAction) {
    if (!uiState.model || uiState.model.mode !== 'import') return;
    uiState.model.sections.forEach((sec) => {
      sec.items.forEach((item) => {
        if (item.status !== 'conflict') return;
        if (targetAction === 'merge') {
          if (item.supportsMerge) {
            setItemAction(item, 'merge');
          }
        } else if (targetAction === 'replace') {
          setItemAction(item, 'replace');
        } else if (targetAction === 'skip') {
          setItemAction(item, 'skip');
        }
      });
    });
    renderTransferModal();
  }

  function applyExportBulkSelection(selectAll) {
    if (!uiState.model || uiState.model.mode !== 'export') return;
    uiState.model.sections.forEach((sec) => {
      sec.items.forEach((item) => {
        toggleItemSelection('export', item, selectAll);
      });
    });
    renderTransferModal();
  }

  function renderStatusIndicator(status, action) {
    if (status === 'new') {
      return `<span class="rt-status rt-status-new" title="Новая позиция — отсутствует в текущем сборнике"><i class="bx bx-plus-circle"></i><span>Новая</span></span>`;
    }
    if (status === 'conflict') {
      if (action === 'skip') {
        return `<span class="rt-status rt-status-muted" title="Совпадение будет пропущено"><i class="bx bx-skip-next-circle"></i><span>Пропустить</span></span>`;
      }
      return `<span class="rt-status rt-status-conflict" title="Позиция уже есть в текущем сборнике и отличается"><i class="bx bx-git-compare"></i><span>Совпадение</span></span>`;
    }
    if (status === 'unchanged') {
      return `<span class="rt-status rt-status-muted" title="Полностью совпадает с текущей позицией"><i class="bx bx-check"></i><span>Без изменений</span></span>`;
    }
    return '';
  }

  function renderDiffTableHtml(diffRows) {
    if (!diffRows || diffRows.length === 0) {
      return `<div class="text-muted small py-1">Структура позиции отличается от текущей.</div>`;
    }
    const body = diffRows.map((r) => `
      <tr>
        <td class="fw-semibold text-body-secondary pe-3 text-nowrap">${localEscapeHtml(r.field)}</td>
        <td class="text-body-secondary pe-3">${localEscapeHtml(r.before)}</td>
        <td class="text-body fw-medium">${localEscapeHtml(r.after)}</td>
      </tr>
    `).join('');
    return `
      <div class="rt-diff-box mt-1 mb-1">
        <table class="table table-sm table-borderless mb-0 rt-diff-table">
          <thead>
            <tr>
              <th class="pe-3">Параметр</th>
              <th class="pe-3">Текущее</th>
              <th>Из файла</th>
            </tr>
          </thead>
          <tbody>${body}</tbody>
        </table>
      </div>
    `;
  }

  function renderTransferModal() {
    const model = uiState.model;
    if (!model) return;

    const isImport = model.mode === 'import';
    const stats = computeModelStats(model);

    // Clamp activeSectionIdx
    if (uiState.activeSectionIdx < 0 || uiState.activeSectionIdx >= model.sections.length) {
      uiState.activeSectionIdx = 0;
    }

    // 1. Header
    const titleEl = getEl('selectiveTransferModalTitle');
    const subtitleEl = getEl('selectiveTransferModalSubtitle');
    if (titleEl) {
      titleEl.textContent = isImport ? 'Выборочный импорт правил' : 'Выборочный экспорт правил';
    }
    if (subtitleEl) {
      subtitleEl.textContent = isImport
        ? `Файл: ${model.fileName} · выберите разделы, позиции и действие для совпадений`
        : 'Выберите нужные разделы и позиции для выгрузки в частичный JSON-файл';
    }

    // 2. Top Toolbar Controls
    const importFiltersEl = getEl('transferImportFilters');
    const exportFiltersEl = getEl('transferExportFilters');
    const bulkActionsEl = getEl('transferImportBulkActions');
    const exportBulkEl = getEl('transferExportBulkActions');
    const btnBulkMerge = getEl('btnTransferBulkMerge');

    if (importFiltersEl) importFiltersEl.classList.toggle('d-none', !isImport);
    if (bulkActionsEl) bulkActionsEl.classList.toggle('d-none', !isImport || stats.conflictCount === 0);
    if (exportFiltersEl) exportFiltersEl.classList.toggle('d-none', isImport);
    if (exportBulkEl) exportBulkEl.classList.toggle('d-none', isImport);
    if (btnBulkMerge) btnBulkMerge.classList.toggle('d-none', stats.compositeConflictCount === 0);

    // Update filter buttons counts & active state
    const filterContainer = isImport ? importFiltersEl : exportFiltersEl;
    if (filterContainer) {
      filterContainer.querySelectorAll('[data-transfer-filter]').forEach((btn) => {
        const val = btn.getAttribute('data-transfer-filter');
        const isActive = val === uiState.statusFilter;
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
        const countSpan = btn.querySelector('.rt-filter-count');
        if (countSpan) {
          if (val === 'all') countSpan.textContent = String(stats.totalItems);
          else if (val === 'new') countSpan.textContent = String(stats.newCount);
          else if (val === 'conflict') countSpan.textContent = String(stats.conflictCount);
          else if (val === 'unchanged') countSpan.textContent = String(stats.unchangedCount);
          else if (val === 'selected') countSpan.textContent = String(stats.selectedItems);
        }
      });
    }

    // Clear search button visibility
    const clearSearchBtn = getEl('transferClearSearchBtn');
    if (clearSearchBtn) {
      clearSearchBtn.classList.toggle('d-none', !uiState.searchQuery);
    }

    // 3. Left Sidebar Sections List
    const sectionsListEl = getEl('transferSectionsList');
    if (sectionsListEl) {
      sectionsListEl.innerHTML = model.sections.map((sec, idx) => {
        const sStat = stats.perSection[idx];
        const isActive = idx === uiState.activeSectionIdx;
        const isEmpty = sStat.total === 0;
        const conflictHint = isImport && sStat.conflicts > 0
          ? `<span class="rt-sec-conflict-dot" title="${pluralizeRu(sStat.conflicts, 'совпадение', 'совпадения', 'совпадений')}">${sStat.conflicts}</span>`
          : '';
        return `
          <div class="rt-section-row ${isActive ? 'active' : ''} ${isEmpty ? 'rt-section-empty' : ''}" data-section-select="${idx}">
            <input type="checkbox"
              class="form-check-input rt-sec-checkbox m-0 flex-shrink-0"
              data-section-check="${idx}"
              ${sStat.checked ? 'checked' : ''}
              ${isEmpty ? 'disabled' : ''}
              aria-label="Выбрать раздел ${localEscapeHtml(sec.label)}">
            <button type="button" class="rt-section-btn" data-section-nav="${idx}">
              <i class="bx ${sec.icon} ${sec.iconClass} fs-6 flex-shrink-0"></i>
              <span class="rt-section-name text-truncate">${localEscapeHtml(sec.shortLabel)}</span>
              ${conflictHint}
              <span class="rt-tabular rt-section-counter">${sStat.selected}/${sStat.total}</span>
            </button>
          </div>
        `;
      }).join('');

      // Apply indeterminate state directly on DOM checkboxes
      sectionsListEl.querySelectorAll('.rt-sec-checkbox').forEach((cb) => {
        const idx = Number(cb.getAttribute('data-section-check'));
        if (stats.perSection[idx]) {
          cb.indeterminate = Boolean(stats.perSection[idx].indeterminate);
        }
      });
    }

    // 4. Right Pane: Active Section Items
    const activeSec = model.sections[uiState.activeSectionIdx];
    const activeSecStat = stats.perSection[uiState.activeSectionIdx];
    const paneTitleEl = getEl('transferActiveSectionTitle');
    const paneMetaEl = getEl('transferActiveSectionMeta');
    const itemsListEl = getEl('transferItemsContainer');
    const bannerEl = getEl('transferNoticeBanner');

    if (bannerEl) {
      if (isImport && stats.newCount === 0 && stats.conflictCount === 0 && stats.totalItems > 0) {
        bannerEl.className = 'rt-notice-banner d-flex align-items-center gap-2 px-3 py-2 border-bottom small';
        bannerEl.innerHTML = `<i class="bx bx-check-circle text-success fs-5 flex-shrink-0"></i><span>Все позиции файла (${stats.totalItems}) полностью совпадают с текущим сборником — изменений не требуется.</span>`;
      } else if (isImport && model.unknownKeys && model.unknownKeys.length > 0) {
        bannerEl.className = 'rt-notice-banner d-flex align-items-center gap-2 px-3 py-2 border-bottom small';
        bannerEl.innerHTML = `<i class="bx bx-info-circle text-primary fs-5 flex-shrink-0"></i><span>Пропущены неизвестные ключи верхнего уровня: ${localEscapeHtml(model.unknownKeys.join(', '))}</span>`;
      } else {
        bannerEl.className = 'd-none';
        bannerEl.innerHTML = '';
      }
    }

    if (activeSec && paneTitleEl) {
      paneTitleEl.innerHTML = `<i class="bx ${activeSec.icon} ${activeSec.iconClass} fs-5"></i><span>${localEscapeHtml(activeSec.label)}</span>`;
    }
    if (activeSec && paneMetaEl && activeSecStat) {
      const parts = [`Выбрано ${activeSecStat.selected} из ${activeSecStat.total}`];
      if (isImport && activeSecStat.newCount > 0) parts.push(`новых: ${activeSecStat.newCount}`);
      if (isImport && activeSecStat.conflicts > 0) parts.push(`совпадений: ${activeSecStat.conflicts}`);
      paneMetaEl.textContent = parts.join(' · ');
    }

    if (activeSec && itemsListEl) {
      const visibleItems = activeSec.items
        .map((item, itemIdx) => ({ item, itemIdx }))
        .filter(({ item }) => itemMatchesFilters(model.mode, item, uiState.searchQuery, uiState.statusFilter));

      if (activeSec.items.length === 0) {
        itemsListEl.innerHTML = `
          <div class="rt-empty-state text-center py-5 px-3">
            <i class="bx bx-folder-open fs-1 text-body-secondary opacity-50 mb-2 d-block"></i>
            <div class="fw-semibold text-body mb-1">Раздел пуст</div>
            <div class="small text-body-secondary">В текущем сборнике нет позиций в этом разделе.</div>
          </div>
        `;
      } else if (visibleItems.length === 0) {
        itemsListEl.innerHTML = `
          <div class="rt-empty-state text-center py-5 px-3">
            <i class="bx bx-filter-alt fs-1 text-body-secondary opacity-50 mb-2 d-block"></i>
            <div class="fw-semibold text-body mb-1">Нет подходящих позиций</div>
            <div class="small text-body-secondary mb-3">По текущему поиску или фильтру в разделе «${localEscapeHtml(activeSec.label)}» ничего не найдено.</div>
            <button type="button" class="btn btn-sm btn-outline-secondary" id="btnTransferResetFiltersInline">Сбросить фильтры</button>
          </div>
        `;
      } else {
        itemsListEl.innerHTML = visibleItems.map(({ item, itemIdx }) => {
          const cbState = getItemCheckboxState(model.mode, item);
          const effective = isItemEffectivelySelected(model.mode, item);
          const hasChildren = Boolean(item.children && item.children.length > 0);
          const isMutedRow = isImport && (!effective || item.status === 'unchanged');

          // Per-conflict action control
          let actionControlHtml = '';
          if (isImport && item.status === 'conflict') {
            const mergeBtn = item.supportsMerge
              ? `<button type="button" class="btn btn-xs rt-action-btn ${item.action === 'merge' ? 'active-merge' : ''}" data-item-action="merge" data-sec-idx="${uiState.activeSectionIdx}" data-item-idx="${itemIdx}" title="Добавить новые и обновить выбранные, сохранив локальные">Объединить</button>`
              : '';
            actionControlHtml = `
              <div class="btn-group btn-group-sm rt-action-group flex-shrink-0" role="group" aria-label="Действие при совпадении">
                <button type="button" class="btn btn-xs rt-action-btn ${item.action === 'replace' ? 'active-replace' : ''}" data-item-action="replace" data-sec-idx="${uiState.activeSectionIdx}" data-item-idx="${itemIdx}" title="Заменить текущую позицию данными из файла">Заменить</button>
                ${mergeBtn}
                <button type="button" class="btn btn-xs rt-action-btn ${item.action === 'skip' ? 'active-skip' : ''}" data-item-action="skip" data-sec-idx="${uiState.activeSectionIdx}" data-item-idx="${itemIdx}" title="Оставить текущую позицию без изменений">Пропустить</button>
              </div>
            `;
          }

          const diffToggleHtml = isImport && item.status === 'conflict'
            ? `<button type="button" class="btn btn-link btn-sm p-0 rt-diff-toggle text-decoration-none flex-shrink-0" data-toggle-diff="${uiState.activeSectionIdx}:${itemIdx}" title="Показать отличия между текущей позицией и файлом">
                 <i class="bx ${item.diffExpanded ? 'bx-chevron-up' : 'bx-detail'}"></i>
                 <span>Отличия</span>
               </button>`
            : '';

          const expandChildrenBtn = hasChildren
            ? `<button type="button" class="rt-expand-btn flex-shrink-0" data-toggle-expand="${uiState.activeSectionIdx}:${itemIdx}" aria-expanded="${item.expanded ? 'true' : 'false'}" title="${item.expanded ? 'Свернуть позиции' : 'Развернуть вложенные позиции'}">
                 <i class="bx ${item.expanded ? 'bx-chevron-down' : 'bx-chevron-right'}"></i>
               </button>`
            : `<span class="rt-expand-spacer flex-shrink-0"></span>`;

          const codeTag = item.code
            ? `<code class="rt-item-code">${localEscapeHtml(item.code)}</code>`
            : '';

          let childrenSelectedLabel = '';
          if (hasChildren) {
            const cSel = item.children.filter((c) => c.selected && (!isImport || c.action !== 'skip')).length;
            childrenSelectedLabel = `<span class="rt-tabular rt-child-count-tag">${cSel}/${item.children.length}</span>`;
          }

          // Diff drawer
          const diffDrawerHtml = (isImport && item.status === 'conflict' && item.diffExpanded)
            ? `<div class="rt-item-drawer">${renderDiffTableHtml(item.diff)}</div>`
            : '';

          // Children drawer (cable sizes / equipment installation methods)
          let childrenDrawerHtml = '';
          if (hasChildren && item.expanded) {
            const visibleChildren = item.children
              .map((child, childIdx) => ({ child, childIdx }))
              .filter(({ child }) => {
                if (isImport && uiState.statusFilter === 'new' && child.status !== 'new') return false;
                if (isImport && uiState.statusFilter === 'conflict' && child.status !== 'conflict') return false;
                if (isImport && uiState.statusFilter === 'unchanged' && child.status !== 'unchanged') return false;
                if (!isImport && uiState.statusFilter === 'selected' && !child.selected) return false;
                // If parent matched search query directly, show all children; otherwise filter children
                if (uiState.searchQuery) {
                  const q = uiState.searchQuery.toLowerCase();
                  const parentDirectMatch = item.title.toLowerCase().includes(q) || (item.code && item.code.toLowerCase().includes(q));
                  if (!parentDirectMatch && !childMatchesQuery(child, uiState.searchQuery)) return false;
                }
                return true;
              });

            const childRowsHtml = visibleChildren.map(({ child, childIdx }) => {
              const childActive = child.selected && (!isImport || child.action !== 'skip');
              const childMuted = isImport && (!childActive || child.status === 'unchanged');

              let childActionHtml = '';
              if (isImport && child.status === 'conflict') {
                childActionHtml = `
                  <div class="btn-group btn-group-sm rt-action-group flex-shrink-0" role="group">
                    <button type="button" class="btn btn-xs rt-action-btn ${child.action === 'replace' ? 'active-replace' : ''}" data-child-action="replace" data-sec-idx="${uiState.activeSectionIdx}" data-item-idx="${itemIdx}" data-child-idx="${childIdx}">Заменить</button>
                    <button type="button" class="btn btn-xs rt-action-btn ${child.action === 'skip' ? 'active-skip' : ''}" data-child-action="skip" data-sec-idx="${uiState.activeSectionIdx}" data-item-idx="${itemIdx}" data-child-idx="${childIdx}">Пропустить</button>
                  </div>
                `;
              }

              const childDiffBtn = isImport && child.status === 'conflict' && child.diff && child.diff.length > 0
                ? `<button type="button" class="btn btn-link btn-sm p-0 rt-diff-toggle text-decoration-none flex-shrink-0" data-toggle-child-diff="${uiState.activeSectionIdx}:${itemIdx}:${childIdx}">
                     <i class="bx ${child.diffExpanded ? 'bx-chevron-up' : 'bx-detail'}"></i>
                   </button>`
                : '';

              const childDiffBox = (isImport && child.status === 'conflict' && child.diffExpanded)
                ? `<div class="ps-4 pe-2 pb-2">${renderDiffTableHtml(child.diff)}</div>`
                : '';

              return `
                <div class="rt-child-wrap">
                  <div class="rt-child-row ${childMuted ? 'is-muted' : ''}">
                    <input type="checkbox"
                      class="form-check-input m-0 flex-shrink-0"
                      data-child-check="${uiState.activeSectionIdx}:${itemIdx}:${childIdx}"
                      ${childActive ? 'checked' : ''}
                      aria-label="Выбрать ${localEscapeHtml(child.title)}">
                    <div class="rt-child-main min-w-0 flex-grow-1">
                      <span class="fw-medium rt-tabular">${localEscapeHtml(child.title)}</span>
                      <span class="rt-item-meta text-truncate">${localEscapeHtml(child.meta)}</span>
                    </div>
                    ${isImport ? renderStatusIndicator(child.status, child.action) : ''}
                    ${childDiffBtn}
                    ${childActionHtml}
                  </div>
                  ${childDiffBox}
                </div>
              `;
            }).join('');

            const mergeHint = isImport && item.status === 'conflict' && item.localOnlyChildCount > 0
              ? `<div class="rt-children-hint">
                   <i class="bx bx-info-circle"></i>
                   <span>В текущем сборнике есть ещё ${pluralizeRu(item.localOnlyChildCount, 'локальная позиция', 'локальные позиции', 'локальных позиций')}: при «Объединить» они сохранятся, при «Заменить» будут удалены.</span>
                 </div>`
              : '';

            childrenDrawerHtml = `
              <div class="rt-children-drawer">
                ${mergeHint}
                ${childRowsHtml || '<div class="small text-body-secondary py-2 px-3">Нет вложенных позиций по текущему фильтру.</div>'}
              </div>
            `;
          }

          return `
            <div class="rt-item-block">
              <div class="rt-item-row ${isMutedRow ? 'is-muted' : ''}">
                ${expandChildrenBtn}
                <input type="checkbox"
                  class="form-check-input rt-item-checkbox m-0 flex-shrink-0"
                  data-item-check="${uiState.activeSectionIdx}:${itemIdx}"
                  ${cbState.checked ? 'checked' : ''}
                  aria-label="Выбрать ${localEscapeHtml(item.title)}">
                <div class="rt-item-main min-w-0 flex-grow-1" ${hasChildren ? `data-row-expand="${uiState.activeSectionIdx}:${itemIdx}" style="cursor: pointer;"` : ''}>
                  <div class="d-flex align-items-center gap-2 min-w-0">
                    <span class="rt-item-title text-truncate">${localEscapeHtml(item.title)}</span>
                    ${codeTag}
                    ${childrenSelectedLabel}
                  </div>
                  <div class="rt-item-meta text-truncate rt-tabular">${localEscapeHtml(item.meta)}</div>
                </div>
                <div class="rt-item-controls d-flex align-items-center gap-2 flex-shrink-0">
                  ${isImport ? renderStatusIndicator(item.status, item.action) : ''}
                  ${diffToggleHtml}
                  ${actionControlHtml}
                </div>
              </div>
              ${diffDrawerHtml}
              ${childrenDrawerHtml}
            </div>
          `;
        }).join('');

        // Apply indeterminate states on item checkboxes
        itemsListEl.querySelectorAll('.rt-item-checkbox').forEach((cb) => {
          const [sIdx, iIdx] = cb.getAttribute('data-item-check').split(':').map(Number);
          const targetItem = model.sections[sIdx] && model.sections[sIdx].items[iIdx];
          if (targetItem) {
            cb.indeterminate = Boolean(getItemCheckboxState(model.mode, targetItem).indeterminate);
          }
        });
      }
    }

    // 5. Sticky Footer Summary & CTA
    const importFooterSummaryEl = getEl('transferImportFooterSummary');
    const exportFooterControlsEl = getEl('transferExportFooterControls');
    const exportCountSummaryEl = getEl('transferExportCountSummary');
    const applyBtn = getEl('btnTransferPrimaryAction');

    if (importFooterSummaryEl) importFooterSummaryEl.classList.toggle('d-none', !isImport);
    if (exportFooterControlsEl) exportFooterControlsEl.classList.toggle('d-none', isImport);

    if (isImport) {
      if (importFooterSummaryEl) {
        if (stats.totalApplied === 0) {
          importFooterSummaryEl.innerHTML = `<span class="text-body-secondary">Ничего не выбрано для применения</span>`;
        } else {
          const summaryParts = [];
          if (stats.toAdd > 0) summaryParts.push(`<span class="text-success fw-semibold">+${stats.toAdd} новых</span>`);
          if (stats.toReplace > 0) summaryParts.push(`<span class="text-warning-emphasis fw-semibold">${stats.toReplace} замен</span>`);
          if (stats.toMerge > 0) summaryParts.push(`<span class="text-primary fw-semibold">${stats.toMerge} объедин.</span>`);
          if (stats.toSkip > 0) summaryParts.push(`<span class="text-body-secondary">${stats.toSkip} пропущено</span>`);
          importFooterSummaryEl.innerHTML = `<span class="rt-tabular d-inline-flex flex-wrap align-items-center gap-2">${summaryParts.join('<span class="text-body-tertiary">·</span>')}</span>`;
        }
      }
      if (applyBtn) {
        applyBtn.disabled = stats.totalApplied === 0;
        applyBtn.innerHTML = `<i class="bx bx-check"></i><span>Применить импорт${stats.totalApplied > 0 ? ` (${stats.totalApplied})` : ''}</span>`;
      }
    } else {
      if (exportCountSummaryEl) {
        if (stats.selectedItems === 0) {
          exportCountSummaryEl.textContent = 'Ничего не выбрано';
        } else {
          exportCountSummaryEl.textContent = `Выбрано: ${pluralizeRu(stats.selectedItems, 'позиция', 'позиции', 'позиций')} (${pluralizeRu(stats.activeSectionsCount, 'раздел', 'раздела', 'разделов')})`;
        }
      }
      if (applyBtn) {
        applyBtn.disabled = stats.selectedItems === 0;
        applyBtn.innerHTML = `<i class="bx bx-download"></i><span>Скачать JSON${stats.selectedItems > 0 ? ` (${stats.selectedItems})` : ''}</span>`;
      }
    }
  }

  function bindTransferModalEventsOnce() {
    if (uiState.initialized || typeof document === 'undefined') return;
    const modalEl = getEl('selectiveRulesTransferModal');
    if (!modalEl) return;
    uiState.initialized = true;

    // Search input
    const searchInput = getEl('transferSearchInput');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        uiState.searchQuery = String(e.target.value || '').trim();
        renderTransferModal();
      });
    }

    const clearSearchBtn = getEl('transferClearSearchBtn');
    if (clearSearchBtn) {
      clearSearchBtn.addEventListener('click', () => {
        uiState.searchQuery = '';
        if (searchInput) {
          searchInput.value = '';
          searchInput.focus();
        }
        renderTransferModal();
      });
    }

    // Filter buttons (Import & Export)
    modalEl.addEventListener('click', (e) => {
      const filterBtn = e.target.closest('[data-transfer-filter]');
      if (filterBtn) {
        uiState.statusFilter = filterBtn.getAttribute('data-transfer-filter') || 'all';
        renderTransferModal();
        return;
      }

      if (e.target.closest('#btnTransferResetFiltersInline')) {
        uiState.searchQuery = '';
        uiState.statusFilter = 'all';
        if (searchInput) searchInput.value = '';
        renderTransferModal();
        return;
      }

      // Section navigation click
      const secNavBtn = e.target.closest('[data-section-nav]');
      if (secNavBtn) {
        uiState.activeSectionIdx = Number(secNavBtn.getAttribute('data-section-nav')) || 0;
        renderTransferModal();
        return;
      }

      // Expand/collapse children
      const expandTrigger = e.target.closest('[data-toggle-expand], [data-row-expand]');
      if (expandTrigger) {
        const attr = expandTrigger.getAttribute('data-toggle-expand') || expandTrigger.getAttribute('data-row-expand');
        const [sIdx, iIdx] = attr.split(':').map(Number);
        const item = uiState.model && uiState.model.sections[sIdx] && uiState.model.sections[sIdx].items[iIdx];
        if (item && item.children && item.children.length > 0) {
          item.expanded = !item.expanded;
          renderTransferModal();
        }
        return;
      }

      // Toggle item diff drawer
      const diffBtn = e.target.closest('[data-toggle-diff]');
      if (diffBtn) {
        const [sIdx, iIdx] = diffBtn.getAttribute('data-toggle-diff').split(':').map(Number);
        const item = uiState.model && uiState.model.sections[sIdx] && uiState.model.sections[sIdx].items[iIdx];
        if (item) {
          item.diffExpanded = !item.diffExpanded;
          renderTransferModal();
        }
        return;
      }

      // Toggle child diff drawer
      const childDiffBtn = e.target.closest('[data-toggle-child-diff]');
      if (childDiffBtn) {
        const [sIdx, iIdx, cIdx] = childDiffBtn.getAttribute('data-toggle-child-diff').split(':').map(Number);
        const child = uiState.model && uiState.model.sections[sIdx] && uiState.model.sections[sIdx].items[iIdx] && uiState.model.sections[sIdx].items[iIdx].children[cIdx];
        if (child) {
          child.diffExpanded = !child.diffExpanded;
          renderTransferModal();
        }
        return;
      }

      // Item per-conflict action button
      const itemActionBtn = e.target.closest('[data-item-action]');
      if (itemActionBtn) {
        const action = itemActionBtn.getAttribute('data-item-action');
        const sIdx = Number(itemActionBtn.getAttribute('data-sec-idx'));
        const iIdx = Number(itemActionBtn.getAttribute('data-item-idx'));
        const item = uiState.model && uiState.model.sections[sIdx] && uiState.model.sections[sIdx].items[iIdx];
        if (item) {
          setItemAction(item, action);
          renderTransferModal();
        }
        return;
      }

      // Child per-conflict action button
      const childActionBtn = e.target.closest('[data-child-action]');
      if (childActionBtn) {
        const action = childActionBtn.getAttribute('data-child-action');
        const sIdx = Number(childActionBtn.getAttribute('data-sec-idx'));
        const iIdx = Number(childActionBtn.getAttribute('data-item-idx'));
        const cIdx = Number(childActionBtn.getAttribute('data-child-idx'));
        const item = uiState.model && uiState.model.sections[sIdx] && uiState.model.sections[sIdx].items[iIdx];
        const child = item && item.children && item.children[cIdx];
        if (item && child) {
          if (action === 'skip') {
            child.action = 'skip';
            child.selected = false;
          } else {
            child.action = 'replace';
            child.selected = true;
          }
          syncParentAfterChildChange('import', item);
          renderTransferModal();
        }
        return;
      }

      // Section visible select/deselect
      if (e.target.closest('#btnTransferSelectVisible')) {
        const sec = uiState.model && uiState.model.sections[uiState.activeSectionIdx];
        if (sec) {
          sec.items.forEach((item) => {
            if (!itemMatchesFilters(uiState.model.mode, item, uiState.searchQuery, uiState.statusFilter)) return;
            if (uiState.model.mode === 'import' && item.status === 'unchanged' && uiState.statusFilter !== 'unchanged') return;
            toggleItemSelection(uiState.model.mode, item, true);
          });
          renderTransferModal();
        }
        return;
      }

      if (e.target.closest('#btnTransferDeselectVisible')) {
        const sec = uiState.model && uiState.model.sections[uiState.activeSectionIdx];
        if (sec) {
          sec.items.forEach((item) => {
            if (!itemMatchesFilters(uiState.model.mode, item, uiState.searchQuery, uiState.statusFilter)) return;
            toggleItemSelection(uiState.model.mode, item, false);
          });
          renderTransferModal();
        }
        return;
      }

      // Bulk conflict buttons (Import)
      if (e.target.closest('#btnTransferBulkReplace')) {
        applyBulkConflictAction('replace');
        return;
      }
      if (e.target.closest('#btnTransferBulkMerge')) {
        applyBulkConflictAction('merge');
        return;
      }
      if (e.target.closest('#btnTransferBulkSkip')) {
        applyBulkConflictAction('skip');
        return;
      }

      // Bulk selection buttons (Export)
      if (e.target.closest('#btnTransferExportSelectAll')) {
        applyExportBulkSelection(true);
        return;
      }
      if (e.target.closest('#btnTransferExportClearAll')) {
        applyExportBulkSelection(false);
        return;
      }
    });

    // Checkbox change delegation
    modalEl.addEventListener('change', (e) => {
      const target = e.target;
      if (!target || target.type !== 'checkbox' || !uiState.model) return;

      if (target.hasAttribute('data-section-check')) {
        const sIdx = Number(target.getAttribute('data-section-check'));
        const sec = uiState.model.sections[sIdx];
        if (sec) {
          toggleSectionSelection(sec, target.checked);
          renderTransferModal();
        }
        return;
      }

      if (target.hasAttribute('data-item-check')) {
        const [sIdx, iIdx] = target.getAttribute('data-item-check').split(':').map(Number);
        const item = uiState.model.sections[sIdx] && uiState.model.sections[sIdx].items[iIdx];
        if (item) {
          toggleItemSelection(uiState.model.mode, item, target.checked);
          renderTransferModal();
        }
        return;
      }

      if (target.hasAttribute('data-child-check')) {
        const [sIdx, iIdx, cIdx] = target.getAttribute('data-child-check').split(':').map(Number);
        const item = uiState.model.sections[sIdx] && uiState.model.sections[sIdx].items[iIdx];
        const child = item && item.children && item.children[cIdx];
        if (item && child) {
          if (uiState.model.mode === 'export') {
            child.selected = target.checked;
          } else {
            child.selected = target.checked;
            if (!target.checked) {
              child.action = 'skip';
            } else {
              child.action = child.status === 'new' ? 'add' : 'replace';
            }
          }
          syncParentAfterChildChange(uiState.model.mode, item);
          renderTransferModal();
        }
      }
    });

    // Primary CTA button (Apply Import or Download Partial Export)
    const applyBtn = getEl('btnTransferPrimaryAction');
    if (applyBtn) {
      applyBtn.addEventListener('click', () => {
        if (!uiState.model) return;
        const bsModal = window.bootstrap && bootstrap.Modal
          ? bootstrap.Modal.getOrCreateInstance(modalEl)
          : null;

        if (uiState.model.mode === 'import') {
          const applied = applyImportModel(uiState.currentRules, uiState.model);
          if (applied.summary.totalApplied === 0) return;
          if (typeof uiState.onApply === 'function') {
            uiState.onApply(applied.rules, applied.summary, uiState.model.fileName);
          }
          if (bsModal) bsModal.hide();
        } else {
          const built = buildPartialExportJson(uiState.currentRules, uiState.model);
          if (built.summary.itemsCount === 0) return;
          const filenameInput = getEl('transferExportFilenameInput');
          const filename = sanitizeExportFilename(filenameInput ? filenameInput.value : 'works_rules_part.json');
          if (typeof uiState.onExport === 'function') {
            uiState.onExport(built.data, filename, built.summary);
          }
          if (bsModal) bsModal.hide();
        }
      });
    }
  }

  function openImportModal({ fileName, currentRules, incomingRules, onApply }) {
    bindTransferModalEventsOnce();
    const model = buildImportModel(currentRules, incomingRules, fileName || 'works_rules.json');

    // Pick first section with conflicts or new items by default
    let initialIdx = 0;
    const firstInteresting = model.sections.findIndex((sec) =>
      sec.items.some((item) => item.status === 'conflict' || item.status === 'new')
    );
    if (firstInteresting >= 0) initialIdx = firstInteresting;

    uiState.model = model;
    uiState.currentRules = deepClone(currentRules || {});
    uiState.activeSectionIdx = initialIdx;
    uiState.searchQuery = '';
    uiState.statusFilter = 'all';
    uiState.onApply = onApply || null;
    uiState.onExport = null;

    const searchInput = getEl('transferSearchInput');
    if (searchInput) searchInput.value = '';

    renderTransferModal();

    const modalEl = getEl('selectiveRulesTransferModal');
    if (modalEl && window.bootstrap && bootstrap.Modal) {
      bootstrap.Modal.getOrCreateInstance(modalEl).show();
    }
    return model;
  }

  function openExportModal({ currentRules, defaultFilename = 'works_rules_part.json', onExport }) {
    bindTransferModalEventsOnce();
    const model = buildExportModel(currentRules || {});

    let initialIdx = model.sections.findIndex((sec) => sec.items.length > 0);
    if (initialIdx < 0) initialIdx = 0;

    uiState.model = model;
    uiState.currentRules = deepClone(currentRules || {});
    uiState.activeSectionIdx = initialIdx;
    uiState.searchQuery = '';
    uiState.statusFilter = 'all';
    uiState.onApply = null;
    uiState.onExport = onExport || null;

    const searchInput = getEl('transferSearchInput');
    if (searchInput) searchInput.value = '';
    const filenameInput = getEl('transferExportFilenameInput');
    if (filenameInput) filenameInput.value = defaultFilename;

    renderTransferModal();

    const modalEl = getEl('selectiveRulesTransferModal');
    if (modalEl && window.bootstrap && bootstrap.Modal) {
      bootstrap.Modal.getOrCreateInstance(modalEl).show();
    }
    return model;
  }

  const rulesTransferApi = {
    SECTION_DEFINITIONS,
    SETTINGS_LABELS,
    deepEqual,
    validateImportPayload,
    buildImportModel,
    buildExportModel,
    computeModelStats,
    applyImportModel,
    buildPartialExportJson,
    sanitizeExportFilename,
    setItemAction,
    toggleItemSelection,
    syncParentAfterChildChange,
    openImportModal,
    openExportModal
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = rulesTransferApi;
  }
  if (typeof globalScope !== 'undefined') {
    globalScope.rulesTransfer = rulesTransferApi;
  }
})(typeof window !== 'undefined' ? window : globalThis);
