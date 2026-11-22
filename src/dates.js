// Datas como strings ISO (YYYY-MM-DD), calculadas em UTC para evitar problemas de fuso.
import { config } from './config.js';

const fmtDia = new Intl.DateTimeFormat('en-CA', { timeZone: config.fuso, year: 'numeric', month: '2-digit', day: '2-digit' });

export function hoje() {
  if (config.hojeFixo) return config.hojeFixo;
  // en-CA formata como YYYY-MM-DD; o fuso vem da config, nao do servidor
  return fmtDia.format(new Date());
}

export function agoraISO() {
  return new Date().toISOString();
}

export function toDate(iso) {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function fmt(date) {
  return date.toISOString().slice(0, 10);
}

export function addDias(iso, n) {
  const d = toDate(iso);
  d.setUTCDate(d.getUTCDate() + n);
  return fmt(d);
}

/** Diferença em dias: b - a. */
export function diffDias(a, b) {
  return Math.round((toDate(b) - toDate(a)) / 86400000);
}

export function maxISO(a, b) {
  return a > b ? a : b;
}

/** Dia 15 do mês seguinte à data. */
export function dia15MesSeguinte(iso) {
  const d = toDate(iso);
  return fmt(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 15)));
}

export function brData(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}
