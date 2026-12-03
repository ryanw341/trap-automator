const normalize = value => String(value ?? '').replace(/\s+/g, ' ').trim();

/** A trigger is an action phrase, never a location-bearing hazard description. */
function triggerAction(trigger) {
  const text = normalize(trigger).replace(/^you\s+/i, '').replace(/[.!?]+$/, '').trim();
  return text ? text.charAt(0).toLowerCase() + text.slice(1) : '';
}

/**
 * Render a standalone description. Recognize the old placeholder introductions
 * used by custom definitions without deleting ordinary prose or prepositions.
 */
export function formatDescription(flavor, { trigger = '', location = 'other' } = {}) {
  let text = normalize(flavor);
  if (!text) return '';
  const legacyIntro = /^(?:As|When)\s+(?:you\s+(?:(?:trigger|disturb|activate|step on)\s+)?)?\{trigger\}(?:\s*\{location\})?(?:\s+(?:is\s+(?:tripped|disturbed|engaged|activated)|completes))?\s*,\s*/i;
  text = text.replace(legacyIntro, '')
    .replace(/^Upon triggering\s+\{trigger\}(?:\s*\{location\})?\s*,\s*/i, '');
  const youPrefix = /^You\s+(?:(?:trigger|disturb|activate|step on)\s+)?\{trigger\}(?:\s*\{location\})?\s*(?:and\s+)?/i;
  const removedYou = youPrefix.test(text);
  text = text.replace(youPrefix, '');
  // Older templates can continue their removed "You" subject with a verb.
  if (removedYou && /^(?:hear|feel|sense|see|notice|spot|detect|smell|taste|observe|perceive|catch|sink|disturb|activate)\b/i.test(text)) {
    text = `You ${text.charAt(0).toLowerCase()}${text.slice(1)}`;
  }
  // Two old presets treated {trigger} as a noun. The configured value is an
  // action phrase, so retain a mechanism subject instead of substituting it.
  text = text.replace(/^Breaking the\s+\{trigger\}\s+completes a circuit and activates\s+/i, 'A circuit activates ')
    .replace(/^The\s+\{trigger\}\s+activates\s+/i, 'The mechanism activates ');
  const place = ['floor', 'wall', 'ceiling'].includes(location) ? location : 'surface';
  text = text.replace(/\{location\}/gi, () => place)
    .replace(/\{trigger\}/gi, () => triggerAction(trigger) || 'disturb the mechanism');
  text = normalize(text).replace(/\s+([,.;!?])/g, '$1');
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : '';
}

/** Compose action and hazard separately; caches have no trigger action. */
export function composeFlavor({ flavor, trigger = '', location = 'other', type = 'trap' } = {}) {
  const action = type === 'trap' ? triggerAction(trigger) : '';
  const description = formatDescription(flavor, { trigger, location });
  return [action ? `You ${action}.` : '', description].filter(Boolean).join(' ');
}
