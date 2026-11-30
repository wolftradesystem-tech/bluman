import { describe, expect, it } from 'vitest';
import { documentoApiAVista } from './documentiUtils';

describe('documentoApiAVista', () => {
  it('conserva i dati di firma del documento usati dalle azioni del Vault', () => {
    const documento = {
      id: 'lettera-firmata',
      tipo: 'firmato',
      fileUrl: '/uploads/Lettera_incarico_firmata.pdf',
      firmato: true,
      firmatoDaStudio: false,
      puoFirmareStudio: true,
    };

    const vista = documentoApiAVista(documento, 'progetto-di-prova');

    expect(vista.dbDoc).toBe(documento);
    expect(vista.dbDoc.puoFirmareStudio).toBe(true);
    expect(vista.dbDoc.id).toBe('lettera-firmata');
  });

  it.each([
    ['/uploads/00000000-0000-0000-0000-000000000001_1796053849182_Lettera_incarico_firmata.pdf?firma=prova', 'Lettera_incarico_firmata.pdf'],
    ['/uploads/1796053848961_Verbale%20di%20firma.pdf', 'Verbale di firma.pdf'],
    ['/uploads/123456_Fattura.pdf', '123456_Fattura.pdf'],
  ])('mostra il nome del documento senza modificare l’indirizzo: %s', (fileUrl, nome) => {
    const vista = documentoApiAVista({ fileUrl }, 'progetto-di-prova');

    expect(vista.nome).toBe(nome);
    expect(vista.titolo).toBe(nome.replace(/\.pdf$/, ''));
    expect(vista.url).toBe(fileUrl);
  });
});
