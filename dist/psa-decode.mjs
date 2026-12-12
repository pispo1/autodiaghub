const hex = (value) => value.toString(16).toUpperCase().padStart(2, '0');
export const formatHex = (bytes) => Array.from(bytes, hex).join(' ');

export function definitionPath(model, parameter) {
  if (model.source && parameter?.source) return model.source.replace(/ecu\.yml$/, parameter.source);
  return parameter ? undefined : model.source;
}

export function parameterLayout(parameter, variant) {
  const alternatives = parameter.alternatives || [];
  if (alternatives.some((layout) => !layout.variants?.length || !variant)) return;
  const matches = alternatives.filter((layout) => layout.variants.includes(variant));
  if (matches.length > 1 || (matches.length === 0 && parameter.variants?.length && !parameter.variants.includes(variant))) return;
  return { ...parameter, ...matches[0] };
}

function extract(field, bytes) {
  const range = /^(\d+)\.([0-7])(?:-(?:(\d+)\.([0-7])|(n)))?$/.exec(field.bits);
  if (!range) return null;
  const [, firstByte, firstBit, lastByte = firstByte, lastBit = firstBit, rest] = range;
  const start = (Number(firstByte) - 1) * 8 + 7 - Number(firstBit);
  const end = rest ? bytes.length * 8 - 1 : (Number(lastByte) - 1) * 8 + 7 - Number(lastBit);
  const width = end - start + 1;
  if (start < 0 || width < 1 || end >= bytes.length * 8) return null;
  const data = start % 8 === 0 && width % 8 === 0 ? bytes.slice(start / 8, (end + 1) / 8) : null;
  if (field.byte_order === 'little_endian' && !data) return null;
  let raw = 0n;
  if (field.byte_order === 'little_endian') {
    for (const byte of [...data].reverse()) raw = raw * 256n + BigInt(byte);
  } else {
    for (let bit = start; bit <= end; bit++) {
      raw = raw * 2n + BigInt((bytes[bit >> 3] >> (7 - bit % 8)) & 1);
    }
  }
  return { raw, data, width };
}

function decodeField(field, bytes) {
  const extracted = extract(field, bytes);
  if (!extracted || field.mux || field.mux_selector) {
    return { status: 'uninterpreted', detail: 'Unsupported field layout' };
  }
  const { raw, data, width } = extracted;
  const rawHex = hex(raw).padStart(Math.ceil(width / 4), '0');
  const result = { rawHex, rawDecimal: String(raw) };
  const invalid = (detail) => ({ ...result, status: 'invalid', detail, value: detail });
  const decoded = (value, detail, numeric) => ({ ...result, status: 'decoded', value, detail, numeric });
  const entry = field.values?.[String(raw)];
  const label = typeof entry === 'string' ? entry : entry?.label;
  if (field.unused || entry?.unused) return invalid(label || 'Reserved');
  if ([field.invalid].flat().some((value) => String(value) === String(raw))) return invalid('Unavailable');
  if (label && /^(?:invalid(?: value)?|reserved|not available|unavailable)$/i.test(label.trim())) return invalid(label);
  if (label) return decoded(label, '0x' + rawHex + ' maps to ' + label);
  if (field.type === 'bytes' && data) {
    return { ...result, status: 'raw', value: formatHex(data), detail: 'Raw bytes as defined by PSA-RE' };
  }
  if (field.type === 'bcd' && width % 4 === 0) {
    const digits = rawHex.slice(-width / 4);
    return /^[0-9]+$/.test(digits) ? decoded(digits, digits + ' read as decimal digits') : invalid('Invalid BCD digits');
  }
  if (['ascii', 'str'].includes(field.type) && data) {
    if (data.every((byte) => byte === 0 || (byte >= 0x20 && byte <= 0x7e))) {
      const value = String.fromCharCode(...data.filter(Boolean)).trim();
      if (value) return decoded(value, formatHex(data) + ' read as ASCII');
    }
    return invalid('Invalid or empty ASCII');
  }
  if (field.type === 'bool' && width === 1) return decoded(raw ? 'Yes' : 'No', raw + ' read as a boolean');
  const enumWithoutScale = field.type === 'enum' && field.factor === undefined && field.offset === undefined;
  if (enumWithoutScale || !['uint', 'int', 'sint', 'enum'].includes(field.type)) {
    return { ...result, status: 'uninterpreted', detail: enumWithoutScale ? 'No documented label' : 'Unsupported field type' };
  }
  const signed = ['int', 'sint'].includes(field.type);
  const value = signed && raw >= 2n ** BigInt(width - 1) ? raw - 2n ** BigInt(width) : raw;
  const factor = field.factor ?? 1;
  const offset = field.offset ?? 0;
  if (!Number.isSafeInteger(Number(value))) {
    if (factor === 1 && offset === 0) {
      return decoded(String(value) + (field.unit ? ' ' + field.unit : ''), 'Exact integer value');
    }
    return { ...result, status: 'uninterpreted', detail: 'Value exceeds numeric scaling precision' };
  }
  const numeric = factor === 1 && offset === 0 ? Number(value) :
    Number((Number(value) * factor + offset).toPrecision(15));
  const scaled = numeric + (field.unit ? ' ' + field.unit : '');
  const formula = value + ' × ' + factor + (offset < 0 ? ' − ' + -offset : offset ? ' + ' + offset : '') + ' = ' + scaled;
  return decoded(scaled, '0x' + rawHex + ' represents ' + value + '. ' + formula, numeric);
}

export function inspectPsaParameter(parameter, bytes, variant) {
  const rawHex = formatHex(bytes);
  const rawDecimal = Array.from(bytes).join(' ');
  let note;
  const fields = [];
  const layout = parameter && parameterLayout(parameter, variant);
  if (!parameter) note = 'No PSA-RE definition for this identifier.';
  else if (!layout || layout.mapped) {
    note = 'This layout requires variant or table information that could not be resolved.';
  } else if (layout.length && bytes.length < layout.length) {
    note = 'Expected ' + layout.length + ' data bytes. ECU returned ' + bytes.length + '.';
  } else {
    const documentedBytes = layout.length ? bytes.slice(0, layout.length) : bytes;
    for (const field of layout.fields || []) {
      fields.push({ key: field.key ?? field.name, name: field.name, bits: field.bits, unit: field.unit,
        ...decodeField(field, documentedBytes) });
    }
    if (documentedBytes.length < bytes.length) {
      note = 'Decoded the documented ' + documentedBytes.length + ' bytes. The remaining ' +
        (bytes.length - documentedBytes.length) + ' bytes have no definition.';
    } else if (fields.some(({ status }) => status === 'uninterpreted')) {
      note = 'Some fields have no usable interpretation.';
    }
  }
  const status = !parameter ? 'undefined' :
    fields.length === 0 ? 'raw' :
    note ? 'partial' :
    fields.some((field) => field.status === 'invalid') ? 'invalid' :
    fields.every((field) => field.status === 'raw') ? 'raw' : 'decoded';
  return { status, fields, rawHex, rawDecimal, note };
}

export function decodePsaParameter(parameter, bytes) {
  return parameterRows(inspectPsaParameter(parameter, bytes));
}

export function parameterRows({ fields, rawHex }) {
  const rows = fields.filter(({ value }) => value !== undefined).map(({ name, value }) => ({ label: name, value }));
  rows.push({ label: 'Raw data', value: rawHex });
  return rows;
}

export function correlatePsaIdentity(links, models, replies, project) {
  const matches = [];
  const references = [];
  for (const { key } of links) {
    const model = models[key];
    const definition = model.identification;
    if (!definition?.bits) continue;
    for (const { request, data, modelKeys } of replies) {
      if (request !== definition.request || (modelKeys && !modelKeys.includes(key))) continue;
      const parameter = model.parameters.find(({ id }) => id === request.slice(2));
      if (parameter?.length && data.length < parameter.length) continue;
      const part = extract(definition, data)?.data;
      if (!part?.length) continue;
      const reference = Array.from(part, hex).join('');
      if (references.some(item => item.key === key && item.reference === reference && item.request === request)) continue;
      references.push({ key, reference, request });
      const candidates = [];
      for (const [variant, details] of Object.entries(model.variants || {})) {
        if (details.cars?.length && !details.cars.includes(project)) continue;
        if (details.parts?.some((partNumber) => partNumber.toUpperCase() === reference)) {
          candidates.push({ variant, vehicleMatch: details.cars?.includes(project) === true });
        }
      }
      const scoped = candidates.filter(candidate => candidate.vehicleMatch);
      for (const { variant } of scoped.length ? scoped : candidates) matches.push({ key, variant, reference, request });
    }
  }
  const resolved = links.flatMap(({ key, variantEvidence: rule }) => {
    const candidates = matches.filter(candidate => candidate.key === key);
    if (!rule || candidates.length < 2 || !candidates.every(({ variant }) => Object.hasOwn(rule.values, variant))) {
      return candidates;
    }
    const values = new Set(replies.flatMap(({ request, data, modelKeys }) => {
      if (request !== rule.request || !modelKeys?.includes(key)) return [];
      const field = extract(rule, data)?.data;
      return field ? [Array.from(field, hex).join('')] : [];
    }));
    if (values.size !== 1) return candidates;
    const [value] = values;
    const narrowed = candidates.filter(({ variant }) => rule.values[variant] === value);
    return narrowed.length ? narrowed : candidates;
  });
  if (resolved.length === 1) return { confidence: 'high', ...resolved[0] };
  if (!matches.length) {
    const equipmentMatches = links.flatMap(({ key, equipmentReference }) => {
      if (!equipmentReference || !references.some(reference => reference.key === key)) return [];
      const { protocol, requestId, responseId, parameters } = models[key];
      const parameter = parameters.find(({ id }) => id === 'F080');
      const field = parameter?.fields.find(({ key }) => key === 'EQUIPMENT_PART_NUMBER');
      if (!field) return [];
      const reply = replies.find(({ request, data, modelKeys }) => {
        if (request !== '22F080' || data.length < (parameter.length ?? 0)) return false;
        if (!modelKeys?.some(candidate => {
          const route = models[candidate];
          return route?.protocol === protocol && route.requestId === requestId && route.responseId === responseId;
        })) return false;
        const part = extract(field, data)?.data;
        return part && Array.from(part, hex).join('') === equipmentReference;
      });
      return reply ? [{ key, reference: equipmentReference, request: reply.request }] : [];
    });
    if (equipmentMatches.length === 1) {
      return { confidence: 'model', modelMatch: equipmentMatches[0], references, matches };
    }
  }
  return { confidence: resolved.length ? 'ambiguous' : references.length ? 'unmatched' : 'responding',
    references, matches: resolved };
}

export function identifiedPsaModelKey(identity) {
  if (typeof identity?.key === 'string') return identity.key;
  if (typeof identity?.modelMatch?.key === 'string') return identity.modelMatch.key;
  if (!Array.isArray(identity?.matches) || !identity.matches.length) return undefined;
  const key = identity.matches[0]?.key;
  return typeof key === 'string' && identity.matches.every(match => match?.key === key) ? key : undefined;
}

export function decodePsaReply(model, requestText, responseText, variant) {
  const request = requestText.replace(/\s/g, '').toUpperCase();
  const response = responseText.replace(/\s/g, '').toUpperCase();
  const prefix = model.protocol === 'UDS' ? '22' : '21';
  const requestLength = prefix === '22' ? 6 : 4;
  if (request.length !== requestLength || !request.startsWith(prefix) || !/^[0-9A-F]+$/.test(request)) {
    throw new Error('Enter one ' + (prefix === '22' ? 'UDS $22 DID' : 'KWP $21 LID') + ' request.');
  }
  if (!/^(?:[0-9A-F]{2})+$/.test(response)) throw new Error('Enter an ECU response as hexadecimal bytes.');
  const id = request.slice(2);
  const expected = (prefix === '22' ? '62' : '61') + id;
  if (!response.startsWith(expected)) {
    if (response.length === 6 && response.startsWith('7F' + prefix)) {
      return { id, request, response, status: 'error', note: 'Negative response code $' + response.slice(4) + '.' };
    }
    throw new Error('The reply does not echo the requested diagnostic identifier.');
  }
  const parameter = model.parameters.find((entry) => entry.id === id);
  const bytes = (response.slice(expected.length).match(/../g) || []).map((byte) => Number.parseInt(byte, 16));
  const decoded = inspectPsaParameter(parameter, bytes, variant);
  return { id, request, response, data: bytes, source: parameter && definitionPath(model, parameter), ...decoded };
}
