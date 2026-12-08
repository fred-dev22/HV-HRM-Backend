// Modeles de contrat par defaut (CDI et CDD) pour la demonstration HV.
//   node scripts/demo-hv-contract-templates.mjs --admin-email ... --admin-password-file <fichier> [--base ...]
// Champs de fusion reconnus : {{nom_candidat}} {{poste}} {{entite}} {{date_debut}} {{date_fin}} {{salaire}}
import { readFileSync } from 'node:fs';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);
const BASE = args.base ?? 'http://localhost:3001/api';
const pw = readFileSync(args['admin-password-file'], 'utf8').trim();

async function call(method, path, body, tok) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: `Bearer ${tok}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${typeof data === 'object' && data ? data.message : text}`);
  return data;
}

const { accessToken } = await call('POST', '/auth/login', { email: args['admin-email'], password: pw });

const COMMUN_FIN = `
ARTICLE 4 - REMUNERATION
Le salarié perçoit une rémunération mensuelle brute de {{salaire}} Ariary, payable à la fin de chaque mois, sous déduction des cotisations sociales et des retenues fiscales en vigueur.

ARTICLE 5 - DUREE DU TRAVAIL
La durée hebdomadaire de travail est de quarante (40) heures, répartie selon le calendrier de l'entreprise. Les heures supplémentaires sont effectuées à la demande de la hiérarchie et rémunérées conformément à la législation en vigueur.

ARTICLE 6 - CONGES
Le salarié bénéficie des congés payés prévus par la législation en vigueur, à raison de deux jours et demi (2,5) par mois de travail effectif, ainsi que des permissions exceptionnelles prévues par l'entreprise.

ARTICLE 7 - OBLIGATIONS DU SALARIE
Le salarié s'engage à exécuter ses fonctions avec loyauté et diligence, à respecter le règlement intérieur, et à observer une stricte confidentialité sur les informations de l'entreprise, pendant et après l'exécution du contrat.

Fait en deux exemplaires originaux.

Pour l'employeur                                   Le salarié, {{nom_candidat}}
(Nom, signature et cachet)                         (Lu et approuvé, signature)
`;

const templates = [
  {
    Name: 'Contrat à durée indéterminée (CDI)',
    ContractType: 'CDI',
    Content: `CONTRAT DE TRAVAIL A DUREE INDETERMINEE

Entre les soussignés :
La société, représentée par son Directeur des Ressources Humaines, ci-après « l'employeur »,
Et {{nom_candidat}}, ci-après « le salarié ».

Il a été convenu et arrêté ce qui suit :

ARTICLE 1 - ENGAGEMENT
Le salarié est engagé en qualité de {{poste}}, au sein de l'entité {{entite}}, à compter du {{date_debut}}, pour une durée indéterminée.

ARTICLE 2 - PERIODE D'ESSAI
Le contrat est soumis à une période d'essai dont la durée est fixée conformément à la législation en vigueur. Durant cette période, chacune des parties peut mettre fin au contrat sans indemnité, dans le respect du préavis légal.

ARTICLE 3 - LIEU DE TRAVAIL
Le salarié exerce ses fonctions au siège de l'entreprise ou en tout autre lieu rattaché à son entité. Il pourra être amené à effectuer des déplacements professionnels.
${COMMUN_FIN}`,
  },
  {
    Name: 'Contrat à durée déterminée (CDD)',
    ContractType: 'CDD',
    Content: `CONTRAT DE TRAVAIL A DUREE DETERMINEE

Entre les soussignés :
La société, représentée par son Directeur des Ressources Humaines, ci-après « l'employeur »,
Et {{nom_candidat}}, ci-après « le salarié ».

Il a été convenu et arrêté ce qui suit :

ARTICLE 1 - ENGAGEMENT ET DUREE
Le salarié est engagé en qualité de {{poste}}, au sein de l'entité {{entite}}, pour une durée déterminée courant du {{date_debut}} au {{date_fin}}, afin de répondre à un besoin temporaire de l'entreprise.

ARTICLE 2 - RENOUVELLEMENT
Le contrat peut être renouvelé dans les conditions prévues par la législation en vigueur. À son terme, il prend fin de plein droit, sans formalité particulière.

ARTICLE 3 - LIEU DE TRAVAIL
Le salarié exerce ses fonctions au siège de l'entreprise ou en tout autre lieu rattaché à son entité. Il pourra être amené à effectuer des déplacements professionnels.
${COMMUN_FIN}`,
  },
];

const existing = await call('GET', '/recruitment/contract-templates', undefined, accessToken);
for (const t of templates) {
  if (existing.some((e) => e.Name === t.Name)) { console.log(`deja   ${t.Name}`); continue; }
  await call('POST', '/recruitment/contract-templates', t, accessToken);
  console.log(`ok     ${t.Name}`);
}
