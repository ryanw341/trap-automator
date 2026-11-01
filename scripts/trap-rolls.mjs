function escapeHTML(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

function reportError(message, error) {
  console.error(`Trap Automator: ${message}`, error);
  globalThis.ui?.notifications?.error?.(`Trap Automator: ${message}`);
}

/**
 * Resolve one actor's save and damage without exposing the DC in public roll
 * configuration or messages. The caller handles the GM's private DC message.
 * Damage is rolled and displayed, never automatically applied to actor HP.
 */
export async function resolveTrapRoll({ trap, actor, token, prompt = true }) {
  if (!trap || !actor) throw new Error('A trap and a triggering actor are required.');
  const ability = String(trap.saveType ?? 'dex').toLowerCase();
  const dc = Number(trap.DC ?? trap.hiddenDC ?? 10);
  if (!Number.isFinite(dc)) throw new Error('The trap has an invalid saving throw DC.');

  let saveRoll;
  try {
    let result;
    if (typeof actor.rollSavingThrow === 'function') {
      // No target/DC goes into the D20Roll or its serialized die options.
      result = await actor.rollSavingThrow({ ability }, { configure: prompt }, { create: false });
    } else if (typeof actor.rollAbilitySave === 'function') {
      result = await actor.rollAbilitySave(ability, { fastForward: !prompt, chatMessage: false });
    } else {
      throw new Error('The actor does not support saving throws.');
    }
    saveRoll = Array.isArray(result) ? result[0] : result;
    if (!saveRoll) return null;
    if (!Number.isFinite(saveRoll.total)) throw new Error('The saving throw did not return a valid total.');
  } catch (error) {
    reportError('The saving throw could not be rolled. Check the actor and try again.', error);
    return null;
  }

  const saveTotal = saveRoll.total;
  const success = saveTotal >= dc;
  const formula = String(trap.damageFormula ?? '').trim();
  const halfDamage = success && !!trap.halfDamageOnSuccess;
  const shouldRollDamage = !!formula && (!success || halfDamage);
  const damageType = String(trap.damageType ?? '').trim();
  let damageRoll;
  let damageTotal = 0;
  let damageError = false;

  if (shouldRollDamage) {
    try {
      const DamageRoll = globalThis.CONFIG?.Dice?.DamageRoll ?? globalThis.Roll;
      if (!DamageRoll) throw new Error('No dice roller is available.');
      const options = damageType ? { type: damageType } : {};
      damageRoll = new DamageRoll(formula, actor.getRollData?.() ?? {}, options);
      await damageRoll.evaluate();
      if (!Number.isFinite(damageRoll.total)) throw new Error('The damage roll did not return a valid total.');
      damageTotal = halfDamage ? Math.floor(damageRoll.total / 2) : damageRoll.total;
    } catch (error) {
      damageRoll = undefined;
      damageTotal = null;
      damageError = true;
      reportError('Damage could not be rolled. Ask the GM to check the trap\'s damage formula.', error);
    }
  }

  const resultText = success
    ? (trap.successText ?? 'You avoid the trap.')
    : (trap.failText ?? 'You are harmed by the trap.');
  let damageText = '<p>No damage.</p>';
  if (damageError) damageText = '<p>Damage could not be rolled. Ask the GM to check the trap\'s damage formula.</p>';
  else if (damageRoll) {
    const typeLabel = damageType ? ` ${escapeHTML(damageType)}` : '';
    const halfLabel = halfDamage ? ` (half of ${escapeHTML(damageRoll.total)}, rounded down)` : '';
    damageText = `<p><strong>Damage: ${escapeHTML(damageTotal)}${typeLabel}</strong>${halfLabel}.</p>`;
  }

  const content = [
    `<p><strong>Trap triggered: ${escapeHTML(trap.name || 'Unknown trap')}</strong></p>`,
    trap.flavor ? `<p>${escapeHTML(trap.flavor)}</p>` : '',
    `<p>${escapeHTML(ability.toUpperCase())} save: <strong>${escapeHTML(saveTotal)}</strong>.</p>`,
    `<p><strong>${success ? 'Success' : 'Failure'}.</strong> ${escapeHTML(resultText)}</p>`,
    damageText
  ].join('\n');

  // A message with evaluated rolls is a roll message in both Foundry v13 and
  // v14. Do not use the removed numeric CHAT_MESSAGE_TYPES.ROLL or add trap flags.
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor, token }),
    content,
    rolls: damageRoll ? [saveRoll, damageRoll] : [saveRoll]
  });
  return { success, saveTotal, damageTotal };
}
