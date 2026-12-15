import { readFileSync } from 'node:fs';
import { PermissionFlagsBits } from 'discord.js';

export class TemplateError extends Error {}

const KEY_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const COLOR_PATTERN = /^#[0-9a-f]{6}$/i;
const CHANNEL_TYPES = new Set(['text', 'voice']);

const isPlainObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value) => (typeof value === 'string' ? value.trim() : '');

function checkKey(value, where, problems, seen) {
  const key = text(value);
  if (!KEY_PATTERN.test(key)) {
    problems.push(`${where}: key "${key}" must be 1-32 characters of a-z, 0-9, "_" or "-".`);
    return key;
  }
  if (seen.has(key)) problems.push(`${where}: duplicate key "${key}".`);
  seen.add(key);
  return key;
}

function checkName(value, where, problems, seen) {
  const name = text(value);
  if (!name) problems.push(`${where}: name is required.`);
  else if (name.length > 100) problems.push(`${where}: name "${name}" is longer than 100 characters.`);
  else if (name.startsWith('@')) problems.push(`${where}: name "${name}" must not start with "@".`);
  const normalized = name.toLowerCase();
  if (normalized && seen.has(normalized)) problems.push(`${where}: duplicate name "${name}".`);
  if (normalized) seen.add(normalized);
  return name;
}

function checkRoleKeys(list, roleKeys, where, problems) {
  const values = Array.isArray(list) ? list : [];
  for (const entry of values) {
    const key = text(entry);
    if (!roleKeys.has(key)) problems.push(`${where}: unknown role key "${key}".`);
  }
  return values.map(text).filter((key) => roleKeys.has(key));
}

function normalizeChannels(rawChannels, where, roleKeys, problems) {
  if (!Array.isArray(rawChannels)) {
    problems.push(`${where}: channels must be an array.`);
    return [];
  }
  const seenKeys = new Set();
  const seenNames = new Set();
  const channels = [];
  for (const [index, raw] of rawChannels.entries()) {
    const place = `${where}.channels[${index}]`;
    if (!isPlainObject(raw)) {
      problems.push(`${place}: must be an object.`);
      continue;
    }
    const key = checkKey(raw.key, place, problems, seenKeys);
    const name = checkName(raw.name, place, problems, seenNames);
    const type = text(raw.type).toLowerCase();
    if (!CHANNEL_TYPES.has(type)) problems.push(`${place}: type must be "text" or "voice".`);
    channels.push({
      key,
      name,
      type,
      topic: text(raw.topic) || null,
      readOnlyRoles: checkRoleKeys(raw.readOnlyRoles, roleKeys, place, problems),
      privateRoles: checkRoleKeys(raw.privateRoles, roleKeys, place, problems),
    });
  }
  return channels;
}

/**
 * Turns the raw JSON into a plan-ready shape and collects every problem.
 * Throws one TemplateError that lists all problems, so one fix pass is enough.
 */
export function normalizeTemplate(raw) {
  const problems = [];
  if (!isPlainObject(raw)) throw new TemplateError('template.json must contain a JSON object.');
  if (raw.version !== 1) problems.push('version must be 1.');

  const roles = [];
  const roleKeys = new Set();
  const roleByName = new Set();
  if (!Array.isArray(raw.roles)) problems.push('roles must be an array.');
  for (const [index, value] of (Array.isArray(raw.roles) ? raw.roles : []).entries()) {
    const place = `roles[${index}]`;
    if (!isPlainObject(value)) {
      problems.push(`${place}: must be an object.`);
      continue;
    }
    const key = checkKey(value.key, place, problems, roleKeys);
    const name = checkName(value.name, place, problems, roleByName);
    const color = value.color == null ? null : text(value.color);
    if (color && !COLOR_PATTERN.test(color)) problems.push(`${place}: color "${color}" must look like "#2FBF71".`);
    const permissions = [];
    if (value.permissions != null && !Array.isArray(value.permissions)) problems.push(`${place}: permissions must be an array of names.`);
    for (const permission of Array.isArray(value.permissions) ? value.permissions : []) {
      const name_ = text(permission);
      if (!Object.hasOwn(PermissionFlagsBits, name_)) problems.push(`${place}: unknown permission "${name_}".`);
      else permissions.push(name_);
    }
    roles.push({
      key,
      name,
      color: color ? color.toUpperCase() : null,
      hoist: value.hoist === true,
      mentionable: value.mentionable === true,
      permissions,
    });
  }

  const categories = [];
  const categoryKeys = new Set();
  const categoryNames = new Set();
  if (!Array.isArray(raw.categories)) problems.push('categories must be an array.');
  for (const [index, value] of (Array.isArray(raw.categories) ? raw.categories : []).entries()) {
    const place = `categories[${index}]`;
    if (!isPlainObject(value)) {
      problems.push(`${place}: must be an object.`);
      continue;
    }
    const key = checkKey(value.key, place, problems, categoryKeys);
    const name = checkName(value.name, place, problems, categoryNames);
    categories.push({ key, name, channels: normalizeChannels(value.channels ?? [], place, roleKeys, problems) });
  }

  const tracks = [];
  const trackKeys = new Set();
  const registrantTracks = new Set();
  const trackChannelKeys = new Set();
  if (raw.tracks != null && !Array.isArray(raw.tracks)) problems.push('tracks must be an array.');
  for (const [index, value] of (Array.isArray(raw.tracks) ? raw.tracks : []).entries()) {
    const place = `tracks[${index}]`;
    if (!isPlainObject(value)) {
      problems.push(`${place}: must be an object.`);
      continue;
    }
    const key = checkKey(value.key, place, problems, trackKeys);
    const registrantTrack = text(value.registrantTrack);
    if (!registrantTrack) problems.push(`${place}: registrantTrack is required.`);
    else if (registrantTracks.has(registrantTrack.toLowerCase())) problems.push(`${place}: duplicate registrantTrack "${registrantTrack}".`);
    else registrantTracks.add(registrantTrack.toLowerCase());
    const categoryKey = text(value.category);
    if (!categoryKeys.has(categoryKey)) problems.push(`${place}: category "${categoryKey}" does not exist.`);
    const channels = normalizeChannels(value.channels ?? [], place, roleKeys, problems);
    for (const channel of channels) {
      if (trackChannelKeys.has(channel.key)) problems.push(`${place}: duplicate channel key "${channel.key}" across tracks.`);
      trackChannelKeys.add(channel.key);
    }
    tracks.push({ key, label: text(value.label), registrantTrack, categoryKey, channels });
  }

  if (problems.length) {
    const head = problems.length === 1 ? 'template.json has 1 problem:' : `template.json has ${problems.length} problems:`;
    throw new TemplateError(`${head}\n- ${problems.join('\n- ')}`);
  }

  // Track channels live inside the category named by the track.
  const merged = categories.map((category) => ({ ...category, channels: [...category.channels] }));
  for (const track of tracks) {
    const target = merged.find((category) => category.key === track.categoryKey);
    for (const channel of track.channels) {
      target.channels.push({ ...channel, trackKey: track.key, registrantTrack: track.registrantTrack });
    }
  }

  return { version: 1, roles, categories: merged, tracks };
}

export function loadTemplate(path) {
  let raw;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    throw new TemplateError(`template.json could not be read at ${path}.`);
  }
  try {
    return normalizeTemplate(JSON.parse(raw));
  } catch (error) {
    if (error instanceof TemplateError) throw error;
    throw new TemplateError(`template.json is not valid JSON: ${error.message}`);
  }
}
