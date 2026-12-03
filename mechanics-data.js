export function decodeFailureModel(data, manifest) {
  const n = data.pointCount;
  const steps = manifest.pressureMPa.length;
  if (!Number.isInteger(n) || n < 1 || data.points.length !== n * 3 || !data.points.every(Number.isFinite)) throw new Error('Invalid model coordinates');
  const decoded = { ...data, masks: {} };
  for (const kind of ['tf', 'cf']) {
    const strengths = manifest[kind === 'tf' ? 'tfStrengthMPa' : 'cfStrengthMPa'];
    const binary = atob(data[kind].bits);
    const bytes = Uint8Array.from(binary, value => value.charCodeAt(0));
    if (bytes.length !== Math.ceil(strengths.length * steps * n / 8)) throw new Error('Invalid failure field length');
    if (data[kind].counts.length !== strengths.length || data[kind].counts.some(row => row.length !== steps)) throw new Error('Invalid failure counts');
    decoded.masks[kind] = bytes;
  }
  return decoded;
}

export function aggregateFailureModels(models, manifest) {
  const expected = new Map(manifest.models.map(model => [model.id, model]));
  if (!Number.isInteger(manifest.modelCount) || manifest.modelCount < 1 || expected.size !== manifest.modelCount || manifest.models.length !== manifest.modelCount || !Array.isArray(models) || models.length !== manifest.modelCount) throw new Error('All supplied models are required');
  const seen = new Set(), lower = [Infinity, Infinity, Infinity], upper = [-Infinity, -Infinity, -Infinity], boundary = [], offsets = [];
  const counts = Object.fromEntries(['tf', 'cf'].map(kind => [kind, { counts: manifest[kind === 'tf' ? 'tfStrengthMPa' : 'cfStrengthMPa'].map(() => manifest.pressureMPa.map(() => 0)) }]));
  let pointCount = 0;
  for (const model of models) {
    const entry = expected.get(model.id);
    if (!entry || seen.has(model.id) || model.isAggregate || !Number.isInteger(model.pointCount) || model.pointCount !== entry.pointCount || model.points.length !== model.pointCount * 3 || !model.points.every(Number.isFinite)) throw new Error('All supplied models must have unique, matching identities and coordinates');
    seen.add(model.id);offsets.push(pointCount);pointCount += model.pointCount;
    const { center, radii, angleDegrees } = model.chamber || {};
    if (center?.length !== 3 || radii?.length !== 3 || !center.every(Number.isFinite) || !radii.every(value => Number.isFinite(value) && value > 0) || !Number.isFinite(angleDegrees)) throw new Error('Invalid source chamber geometry');
    const angle = angleDegrees * Math.PI / 180, cosine = Math.cos(angle), sine = Math.sin(angle);
    const extent = [Math.hypot(radii[0] * cosine, radii[1] * sine), Math.hypot(radii[0] * sine, radii[1] * cosine), radii[2]];
    for (let axis = 0; axis < 3; axis++) {
      lower[axis] = Math.min(lower[axis], center[axis] - extent[axis]);
      upper[axis] = Math.max(upper[axis], center[axis] + extent[axis]);
    }
    for (let point = 0; point < model.pointCount; point++) {
      const offset = point * 3, x = model.points[offset] - center[0], y = model.points[offset + 1] - center[1], z = model.points[offset + 2] - center[2];
      const q = ((cosine * x + sine * y) / radii[0]) ** 2 + ((-sine * x + cosine * y) / radii[1]) ** 2 + (z / radii[2]) ** 2;
      if (Math.abs(q - 1) < 2e-5) boundary.push(model.points[offset], model.points[offset + 1], model.points[offset + 2]);
    }
    for (const kind of ['tf', 'cf']) {
      const field = model[kind]?.counts, target = counts[kind].counts, steps = manifest.pressureMPa.length;
      if (!(model.masks?.[kind] instanceof Uint8Array) || model.masks[kind].length !== Math.ceil(target.length * steps * model.pointCount / 8) || field?.length !== target.length) throw new Error('Invalid member failure data');
      for (let strength = 0; strength < target.length; strength++) {
        if (field[strength]?.length !== steps) throw new Error('Invalid member failure counts');
        for (let step = 0; step < steps; step++) {
          const count = field[strength][step];
          if (!Number.isInteger(count) || count < 0 || count > model.pointCount) throw new Error('Invalid member failure count');
          target[strength][step] += count;
        }
      }
    }
  }
  const points = new Float32Array(pointCount * 3);
  models.forEach((model, index) => points.set(model.points, offsets[index] * 3));
  return {
    id: 'all', label: 'all', isAggregate: true, memberModels: models, memberOffsets: offsets, modelCount: models.length, pointCount, points,
    chamberPoints: new Float32Array(boundary),
    framing: { center: lower.map((value, axis) => (value + upper[axis]) / 2), radii: lower.map((value, axis) => (upper[axis] - value) / 2) },
    ...counts
  };
}

export function failureFrame(model, manifest, kind, strengthIndex, pressureIndex) {
  const strengths = manifest[kind === 'tf' ? 'tfStrengthMPa' : 'cfStrengthMPa'];
  const steps = manifest.pressureMPa.length;
  if (!['tf','cf'].includes(kind) || !Number.isInteger(strengthIndex) || strengthIndex < 0 || strengthIndex >= strengths.length || !Number.isInteger(pressureIndex) || pressureIndex < 0 || pressureIndex >= steps) throw new Error('Failure selection is outside the supplied experiment');
  if (model.isAggregate) {
    const mask = new Uint8Array(model.pointCount);
    let offset = 0, count = 0;
    for (const member of model.memberModels) {
      const frame = failureFrame(member, manifest, kind, strengthIndex, pressureIndex);
      mask.set(frame.mask, offset);offset += member.pointCount;count += frame.count;
    }
    if (offset !== model.pointCount || count !== model[kind].counts[strengthIndex][pressureIndex]) throw new Error('Aggregate failure count does not match its members');
    return { mask, count, pressureMPa: manifest.pressureMPa[pressureIndex] };
  }
  const start = (strengthIndex * steps + pressureIndex) * model.pointCount;
  const mask = new Uint8Array(model.pointCount);
  let count = 0;
  for (let i = 0; i < mask.length; i++) {
    const bit = start + i;
    mask[i] = (model.masks[kind][bit >> 3] >> (bit & 7)) & 1;
    count += mask[i];
  }
  if (count !== model[kind].counts[strengthIndex][pressureIndex]) throw new Error('Failure count does not match the exported experiment');
  return { mask, count, pressureMPa: manifest.pressureMPa[pressureIndex] };
}

export function combinedFailureFrame(model, manifest, tfStrengthIndex, cfStrengthIndex, pressureIndex) {
  const tf = failureFrame(model, manifest, 'tf', tfStrengthIndex, pressureIndex);
  const cf = failureFrame(model, manifest, 'cf', cfStrengthIndex, pressureIndex);
  const mask = new Uint8Array(model.pointCount);
  let count = 0, overlapCount = 0;
  for (let point = 0; point < mask.length; point++) {
    mask[point] = tf.mask[point] | cf.mask[point];
    count += mask[point];
    overlapCount += tf.mask[point] & cf.mask[point];
  }
  return { tf, cf, mask, count, overlapCount, pressureMPa: manifest.pressureMPa[pressureIndex] };
}
