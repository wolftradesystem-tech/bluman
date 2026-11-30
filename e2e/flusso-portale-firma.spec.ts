// Flusso critico 2: magic link → portale cliente passwordless → firma SES
// dell'engagement letter con OTP via email.
//
// Copre: POST /clienti/:id/magic-link (advisor) → apertura del magic token in
// /portal (sessione cliente, JWT ruolo 'cliente') → scelta della firma OTP →
// canale email verso Mailpit → POST /portal/request-otp → il codice letto
// dalla casella di test → POST /portal/conferma-firma in modalità SES (senza
// firma grafica) → sigillo di firma con Signature ID.
//
// Se l'invio dell'email fallisse il backend annulerebbe l'OTP e risponderebbe
// 502 (src/routes/firma.ts): per questo il flusso passa da un SMTP vero, per
// quanto di test — Mailpit — e non da un mock della chiamata.
import { test, expect } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { AMBIENTE_E2E, loginStaff, leggiEmailDaMailpit } from './helpers';

test('magic link → firma SES della lettera d\'incarico con OTP email', async ({ page, request }, testInfo) => {
  // Lo studio emette il magic link per Belfort dalla propria sessione advisor.
  const tokenAdvisor = await loginStaff(request, AMBIENTE_E2E.advisorEmail, AMBIENTE_E2E.password);
  const resLink = await request.post(
    `${AMBIENTE_E2E.apiBase}/clienti/${AMBIENTE_E2E.clienteBelfort.id}/magic-link`,
    {
      headers: { Authorization: `Bearer ${tokenAdvisor}` },
      data: { email: AMBIENTE_E2E.clienteBelfort.email },
    },
  );
  expect(resLink.ok()).toBeTruthy();
  const { magicUrl } = await resLink.json();
  expect(magicUrl).toContain('/portal?magic_token=');

  // Il cliente apre il link: il token viene consumato e la sessione portale parte dal
  // riepilogo («tocca a te»); la firma dell'incarico sta nella scheda della proposta.
  await page.goto(magicUrl);
  await expect(page.getByRole('tab', { name: '🏠 Riepilogo' })).toBeVisible();
  await page.getByRole('tab', { name: '✍️ Proposta e firma' }).click();
  await expect(page.getByText('Testo completo della lettera d\'incarico')).toBeVisible();
  await expect(page.getByText('€ 15.000,00', { exact: true })).toBeVisible();

  // Scelta della modalità di firma: online con codice OTP.
  await page.getByText('Firma online con codice OTP').first().click();

  // Canale email (l'unico disponibile nell'ambiente E2E: WhatsApp e Telegram
  // non hanno credenziali sulla riga tenant).
  await expect(page.getByText('Dove vuoi ricevere il codice di firma?')).toBeVisible();
  await page.getByText('Email', { exact: true }).first().click();
  const invioOtp = page.waitForResponse((res) => res.request().method() === 'POST' && res.url().endsWith('/portal/request-otp'));
  await page.getByRole('button', { name: '📲 Invia il codice via Email e firma' }).click();
  expect((await invioOtp).ok()).toBeTruthy();

  // Il codice arriva nella casella di test: lo si legge dall'API di Mailpit.
  const emailOtp = await leggiEmailDaMailpit(request, {
    destinatario: AMBIENTE_E2E.clienteBelfort.email,
    oggetto: 'Codice di sicurezza',
  });
  const otp = emailOtp.html.match(/monospace;">\s*(\d{6})\s*<\/span>/)?.[1];
  if (!otp) throw new Error('Codice OTP non trovato nel messaggio di collaudo.');

  const inputOtp = page.getByPlaceholder('• • • • • •');
  await expect(inputOtp).toBeVisible();
  await inputOtp.fill(otp);

  // Percorso SES: firma senza apporre la firma grafica (ammessa per la lettera
  // d'incarico; la FEA la esigerebbe).
  const rispostaFirma = page.waitForResponse((res) => res.request().method() === 'POST' && res.url().endsWith('/portal/verify-otp-and-sign'));
  await page.getByRole('button', { name: 'Firma senza apporre la firma grafica' }).click();

  // Il sigillo di successo con lo Signature ID chiude il flusso.
  const firma = await rispostaFirma;
  expect(firma.ok()).toBeTruthy();
  await expect(page.getByText('Sigillo Univoco:')).toBeVisible();
  const { seal } = await firma.json();
  expect(seal.documentoFirmatoId).toBeTruthy();
  const { riferimentoId } = firma.request().postDataJSON();
  const tokenCliente = await firma.request().headerValue('authorization');
  expect(tokenCliente).toBeTruthy();

  const [downloadCliente, fascicoloStudio] = await Promise.all([
    request.get(`${AMBIENTE_E2E.apiBase}/portal/documenti/${seal.documentoFirmatoId}/download?formato=firmato`, {
      headers: { Authorization: tokenCliente! },
    }),
    request.get(`${AMBIENTE_E2E.apiBase}/documenti`, {
      params: { progettoId: riferimentoId }, headers: { Authorization: `Bearer ${tokenAdvisor}` },
    }),
  ]);
  expect(downloadCliente.ok()).toBeTruthy();
  expect(fascicoloStudio.ok()).toBeTruthy();
  const { url: urlCliente } = await downloadCliente.json();
  const { documenti } = await fascicoloStudio.json();
  const copiaStudio = documenti.find((documento: { id: string }) => documento.id === seal.documentoFirmatoId);
  expect(copiaStudio).toMatchObject({ tipo: 'firmato', fileFirmatoUrl: expect.any(String), puoFirmareStudio: true });
  expect(documenti).toContainEqual(expect.objectContaining({ tipo: 'verbale_firma' }));

  const [fileCliente, fileStudio] = await Promise.all([
    request.get(new URL(urlCliente, AMBIENTE_E2E.apiBase).href),
    request.get(new URL(copiaStudio.fileFirmatoUrl, AMBIENTE_E2E.apiBase).href),
  ]);
  expect(fileCliente.ok()).toBeTruthy();
  expect(fileStudio.ok()).toBeTruthy();
  const pdf = await fileCliente.body();
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  expect(pdf.equals(await fileStudio.body())).toBe(true);
  const percorsoOriginale = testInfo.outputPath('lettera-incarico-firmata.pdf');
  await writeFile(percorsoOriginale, pdf);
  await testInfo.attach('lettera-incarico-firmata.pdf', { path: percorsoOriginale, contentType: 'application/pdf' });

  const indirizzoFirma = `${AMBIENTE_E2E.apiBase}/documenti/${seal.documentoFirmatoId}/firma-studio`;
  const firmaGrafometricaPng = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 280;
    canvas.height = 85;
    const contesto = canvas.getContext('2d')!;
    contesto.fillStyle = '#15274c';
    contesto.font = 'italic 28px serif';
    contesto.fillText('Firma di collaudo', 16, 52);
    return canvas.toDataURL('image/png');
  });
  const dataControfirma = { modalita: 'grafometrica', firmaGrafometricaPng };

  const altroAdvisor = 'elena.russo@bluecode.advisory';
  const tokenAltro = await loginStaff(request, altroAdvisor, AMBIENTE_E2E.password);
  const headersAltro = { Authorization: `Bearer ${tokenAltro}` };
  const cambioTitolare = await request.patch(`${AMBIENTE_E2E.apiBase}/tenant/info`, {
    headers: headersAltro, data: { leadAdvisorEmail: altroAdvisor },
  });
  expect(cambioTitolare.status()).toBe(403);
  const rifiutata = await request.post(indirizzoFirma, { headers: headersAltro, data: dataControfirma });
  expect(rifiutata.status()).toBe(403);
  expect(await rifiutata.json()).toMatchObject({ errore: expect.stringContaining('titolare configurato') });

  const headersStudio = { Authorization: `Bearer ${tokenAdvisor}` };
  const controfirme = await Promise.all([
    request.post(indirizzoFirma, { headers: headersStudio, data: dataControfirma }),
    request.post(indirizzoFirma, { headers: headersStudio, data: dataControfirma }),
  ]);
  expect(controfirme.map((risposta) => risposta.status()).sort()).toEqual([200, 409]);
  const esitoControfirma = await controfirme.find((risposta) => risposta.ok())!.json();
  expect(esitoControfirma.documentoFirmatoId).toBeTruthy();
  expect(esitoControfirma.copiaFirmataErrore).toBeUndefined();

  const [elencoCliente, studioAggiornato] = await Promise.all([
    request.get(`${AMBIENTE_E2E.apiBase}/firme?ambito=engagement_letter`, { headers: { Authorization: tokenCliente! } }),
    request.get(`${AMBIENTE_E2E.apiBase}/documenti`, { params: { progettoId: riferimentoId }, headers: headersStudio }),
  ]);
  expect(elencoCliente.ok()).toBeTruthy();
  expect(studioAggiornato.ok()).toBeTruthy();
  const { firme } = await elencoCliente.json();
  const firmaCliente = firme.find((record: { riferimentoId: string }) => record.riferimentoId === riferimentoId);
  expect(firmaCliente).toMatchObject({ signatureId: seal.signatureId, fileControfirmatoUrl: expect.any(String) });
  const { documenti: documentiAggiornati } = await studioAggiornato.json();
  const copiaClienteInStudio = documentiAggiornati.find((doc: { id: string }) => doc.id === seal.documentoFirmatoId);
  expect(copiaClienteInStudio).toMatchObject({ tipo: 'firmato', puoFirmareStudio: false });
  const copiaControfirmata = documentiAggiornati.find((doc: { id: string }) => doc.id === esitoControfirma.documentoFirmatoId);
  expect(copiaControfirmata).toMatchObject({ tipo: 'firmato', documentoPadreId: seal.documentoFirmatoId, puoFirmareStudio: false });
  expect(documentiAggiornati.filter((doc: { tipo: string }) => doc.tipo === 'verbale_firma')).toHaveLength(
    documenti.filter((doc: { tipo: string }) => doc.tipo === 'verbale_firma').length + 1,
  );

  const [originale, originaleStudio, controfirmataCliente, controfirmataStudio] = await Promise.all([
    request.get(new URL(firmaCliente.fileFirmatoUrl, AMBIENTE_E2E.apiBase).href),
    request.get(new URL(copiaClienteInStudio.fileFirmatoUrl, AMBIENTE_E2E.apiBase).href),
    request.get(new URL(firmaCliente.fileControfirmatoUrl, AMBIENTE_E2E.apiBase).href),
    request.get(new URL(copiaControfirmata.fileFirmatoUrl, AMBIENTE_E2E.apiBase).href),
  ]);
  expect(originale.ok() && originaleStudio.ok() && controfirmataCliente.ok() && controfirmataStudio.ok()).toBeTruthy();
  expect((await originale.body()).equals(pdf)).toBe(true);
  expect((await originaleStudio.body()).equals(pdf)).toBe(true);
  const pdfControfirmato = await controfirmataCliente.body();
  expect(pdfControfirmato.subarray(0, 5).toString()).toBe('%PDF-');
  expect(pdfControfirmato.equals(await controfirmataStudio.body())).toBe(true);
  expect(pdfControfirmato.equals(pdf)).toBe(false);
  const percorsoControfirmata = testInfo.outputPath('lettera-incarico-controfirmata.pdf');
  await writeFile(percorsoControfirmata, pdfControfirmato);
  await testInfo.attach('lettera-incarico-controfirmata.pdf', { path: percorsoControfirmata, contentType: 'application/pdf' });

  await page.goto('/portal');
  await page.getByRole('tab', { name: '✍️ Proposta e firma' }).click();
  await expect(page.getByRole('button', { name: '📥 Scarica lettera controfirmata' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Scarica la copia firmata dal cliente' })).toBeVisible();
});
