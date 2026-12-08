// Candidatures de demonstration (client HV) : depose via la page publique de carrieres,
// avec un CV PDF minimal, comme le ferait un vrai candidat. Puis fait avancer quelques
// candidatures dans le circuit (en etude, entretien, retenue, refusee) pour que l'ecran
// du module Recrutement ne soit pas vide.
//   node scripts/demo-hv-candidates.mjs --admin-email ... --admin-password-file <fichier> [--base ...]
import { readFileSync } from 'node:fs';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);
const BASE = args.base ?? 'http://localhost:3001/api';
const pw = readFileSync(args['admin-password-file'], 'utf8').trim();

async function call(method, path, body, tok, form) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { ...(form ? {} : { 'Content-Type': 'application/json' }), ...(tok ? { Authorization: `Bearer ${tok}` } : {}) },
    body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const text = await res.text();
  let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${typeof data === 'object' && data ? data.message : text}`);
  return data;
}

const { accessToken } = await call('POST', '/auth/login', { email: args['admin-email'], password: pw });
const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');

const offers = await call('GET', '/public/careers');
const list = Array.isArray(offers) ? offers : offers?.items ?? [];
const cands = [
  ['Mamy Rakotonirina', 'mamy.rakotonirina@example.com', '+261 33 11 111 01'], ['Zo Andriambelo', 'zo.andriambelo@example.com', '+261 33 11 111 02'],
  ['Hanta Ravelomanana', 'hanta.ravelomanana@example.com', '+261 33 11 111 03'], ['Tiana Rasolofo', 'tiana.rasolofo@example.com', '+261 33 11 111 04'],
  ['Fidy Randrianasolo', 'fidy.randrianasolo@example.com', '+261 33 11 111 05'],
];
let ci = 0;
for (const o of list) {
  const t = o.token ?? o.Token ?? o.publicToken ?? o.PublicToken;
  if (!t) continue;
  for (let k = 0; k < 3 && ci < cands.length; k += 1, ci += 1) {
    const [name, email, phone] = cands[ci];
    try {
      const ft = await call('GET', '/public/careers/form-token').catch(() => null);
      await new Promise((r) => setTimeout(r, 3500));
      const form = new FormData();
      form.set('CandidateName', name); form.set('CandidateEmail', email); form.set('CandidatePhone', phone);
      if (ft?.token || ft?.FormToken) form.set('FormToken', ft.token ?? ft.FormToken);
      form.set('cv', new Blob([pdf], { type: 'application/pdf' }), `CV-${name.replace(/\s+/g, '-')}.pdf`);
      await call('POST', `/public/careers/${t}/apply`, undefined, undefined, form);
      console.log(`ok   candidature ${name}`);
    } catch (e) { console.log(`ECHEC candidature ${name}: ${e.message}`); }
  }
}

// Avancement : 1re en etude, 2e entretien, 3e retenue, 4e refusee, la derniere reste "nouvelle".
const apps = await call('GET', '/recruitment/applications', undefined, accessToken);
const rows = (Array.isArray(apps) ? apps : apps?.items ?? []).sort((a, b) => String(a.ReceivedAt ?? a.CreatedAt ?? '').localeCompare(String(b.ReceivedAt ?? b.CreatedAt ?? '')));
const flow = ['InReview', 'InterviewScheduled', 'Retained', 'Rejected'];
for (let i = 0; i < Math.min(rows.length, flow.length); i += 1) {
  try { await call('PATCH', `/recruitment/applications/${rows[i].Id}/status`, { Status: flow[i] }, accessToken); console.log(`ok   ${rows[i].CandidateName} -> ${flow[i]}`); }
  catch (e) { console.log(`ECHEC statut ${rows[i].CandidateName}: ${e.message}`); }
}
console.log(`Termine : ${rows.length} candidature(s).`);
