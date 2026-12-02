// Registro de adaptadores por ATS. Cada uno expone fill(page, ctx) y submit(page, ctx).
// Se agregan adaptadores a medida que aparecen ATS nuevos. 'generic' es el fallback heurístico.
import greenhouse from './greenhouse.js';
import ashby from './ashby.js';
import generic from './generic.js';

export const adapters = {
  greenhouse,
  ashby,
  generic,
  // lever, oracle, workday → pendientes (usan 'generic' hasta implementarlos)
};
