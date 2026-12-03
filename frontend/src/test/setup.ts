import '@testing-library/jest-dom/vitest';
import { configure } from '@testing-library/react';

// `scrollIntoView` non esiste in jsdom: i componenti che portano il fuoco su un elemento
// (la chat delle comunicazioni lo fa a ogni messaggio nuovo) facevano fallire il test con
// «Not implemented», un errore che non parla di ciò che si sta verificando. È una lacuna
// dell'ambiente, non un comportamento dell'applicazione: qui si sostituisce con una funzione
// che non fa niente, così resta visibile solo ciò che il test vuole davvero misurare.
if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = function scrollIntoView() { /* jsdom: non c'è da scorrere */ };
}

// Svuota il localStorage prima di ogni test: molte utility (rbac, tenant, http) leggono
// la sessione da lì, e un test che lascia il token in giro falsifica il successivo.
beforeEach(() => {
  localStorage.clear();
});

// Stessa ragione del `testTimeout` in vite.config.ts: `findBy…` e `waitFor` di Testing Library
// smettono di aspettare dopo 1 s, e sul PC delle prove, con le tre parti, la build e il revisore
// insieme, una pagina che carica dai mock può metterci di più (3/12, PR #29: «Salda con F24»
// ancora in caricamento allo scadere). Un elemento che non arriva davvero fallisce comunque, a 10 s.
configure({ asyncUtilTimeout: 10_000 });
