export const analysisPromptSuggestions = [
  {
    id: 'confronto-paesi',
    label: 'Confronto tra Paesi',
    text: [
      'Valuta se e dove trasferire la società. Parti dai dati della pratica e dalla preanalisi per ricostruire Stato di origine, forma societaria, direzione effettiva, attività, mercati, persone, contratti, licenze, asset e fonti di finanziamento.',
      'Confronta la permanenza nello Stato di origine con un massimo di due destinazioni plausibili. Per ciascuna valuta continuità giuridica, residenza fiscale, imposizione in uscita, stabile organizzazione, trattati, sostanza operativa, impatto su personale e contratti, costi e tempi. Distingui ciò che è fattibile da ciò che dipende da autorizzazioni o verifiche.',
      'Ordina le opzioni in base agli obiettivi del cliente e motiva quale preferire e a quali condizioni. Se i dati sono insufficienti, indica quali domande fare prima di scegliere. Cita le fonti ufficiali identificabili e marca i punti da verificare.',
    ].join('\n\n'),
  },
  {
    id: 'fattibilita-destinazione',
    label: 'Fattibilità nel Paese scelto',
    text: [
      'Verifica la fattibilità del trasferimento tra lo Stato di origine e il Paese di destinazione indicato nella richiesta o nella preanalisi. Se la destinazione non è indicata, chiedi di precisarla.',
      'Valuta se gli ordinamenti e la forma societaria consentono una trasformazione transfrontaliera con continuità giuridica. Esamina, quando pertinenti, fusione, costituzione di una società locale o trasferimento di attività. Confronta effetti su soci, creditori, dipendenti, licenze, contratti e asset, anche immateriali.',
      'Riporta requisiti societari e fiscali, criticità che possono impedire il trasferimento e verifiche da affidare ai consulenti nei due Paesi. Chiudi con un esito motivato e condizionato alle fonti e ai fatti accertati.',
    ].join('\n\n'),
  },
  {
    id: 'piano-operativo',
    label: 'Piano operativo per il cliente',
    text: [
      'Prepara una relazione preliminare per il cliente sul percorso di trasferimento indicato nella pratica o nella richiesta. Se manca una scelta, indica quali decisioni servono prima di definire il piano.',
      'Ordina le attività prima, durante e dopo il trasferimento. Per ogni fase indica referente, documenti, autorizzazioni, depositi e dipendenze. Includi gli adempimenti nei due Paesi, le comunicazioni a soci, creditori, dipendenti e controparti, e il destino di contratti, licenze, asset e proprietà intellettuale.',
      'Spiega la struttura prima e dopo l’operazione. Distingui le scadenze documentate dai tempi da confermare e chiudi con le decisioni da sottoporre al cliente e le fonti da verificare.',
    ].join('\n\n'),
  },
];
