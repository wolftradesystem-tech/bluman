export const MODELLO_LETTERA_INCARICO = `
<h1 style="text-align: center; color: #1e1b4b; margin-bottom: 20px; font-size: 20px; text-transform: uppercase; letter-spacing: 0.5px;">
  LETTERA D'INCARICO PROFESSIONALE E MANDATO FIDUCIARIO
</h1>

<p style="text-align: right; color: #64748b; font-size: 11px; margin-bottom: 25px;">
  <strong>Data di emissione:</strong> {{data_odierna}} | <strong>Rif. Pratica:</strong> {{progetto.titolo}}
</p>

<div style="background: #f8fafc; border-left: 4px solid #4338ca; padding: 12px 16px; margin-bottom: 25px; font-size: 11.5px; line-height: 1.6;">
  <strong>TRA LE PARTI:</strong><br/>
  <strong>Lo Studio Professionale:</strong> {{studio.ragione_sociale}}, con sede legale in {{studio.sede_legale}}, P.IVA/TIN {{studio.piva}}, rappresentato da {{studio.lead_advisor}}.<br/><br/>
  <strong>E Il Cliente Committente:</strong> <strong>{{cliente.ragione_sociale}}</strong>, con sede legale in {{cliente.sede_legale}}, Codice Fiscale / P.IVA <code>{{cliente.partita_iva}}</code>, Codice SDI <code>{{cliente.sdi}}</code>, rappresentato dal Sig. <strong>{{cliente.referente}}</strong> (in qualità di Legale Rappresentante e UBO).
</div>

<h3 style="color: #1e1b4b; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px; font-size: 13px; margin-top: 20px;">
  1. OGGETTO DELL'INCARICO
</h3>
<p style="font-size: 11.5px; line-height: 1.6; text-align: justify;">
  Il Cliente affida allo Studio l'incarico professionale di consulenza strategica, assistenza societaria e strutturazione internazionale avente ad oggetto l'esecuzione del progetto denominato <strong>"{{progetto.titolo}}"</strong>, comprensivo delle relative microvoci operative, della redazione degli atti societari, del supporto alla compliance KYC/AML e del coordinamento con le autorità competenti.
</p>

<!-- {{ELENCO_MODULI}} -->

<h3 style="color: #1e1b4b; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px; font-size: 13px; margin-top: 20px;">
  2. COMPENSI PROFESSIONALI E MODALITÀ DI PAGAMENTO
</h3>
<p style="font-size: 11.5px; line-height: 1.6; text-align: justify;">
  Per l'espletamento dell'incarico sopra descritto, viene pattuito un compenso complessivo omnicomprensivo pari ad <strong>{{progetto.importo_totale}}</strong>, oltre eventuali oneri di legge e spese vive anticipate. Il pagamento avverrà tramite bonifico bancario sulle coordinate IBAN dello Studio: <code>{{studio.iban}}</code>, secondo le scadenze concordate nel piano di fatturazione.
</p>

<h3 style="color: #1e1b4b; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px; font-size: 13px; margin-top: 20px;">
  3. RISERVATEZZA E TRATTAMENTO DATI (GDPR)
</h3>
<p style="font-size: 11.5px; line-height: 1.6; text-align: justify;">
  Tutte le informazioni, i documenti patrimoniali e i dati societari scambiati tra le Parti saranno trattati con la massima riservatezza e nel rispetto del Regolamento UE 2016/679 (GDPR), con conservazione crittografata all'interno del Vault Documentale Sicuro dello Studio.
</p>

<h3 style="color: #1e1b4b; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px; font-size: 13px; margin-top: 20px;">
  4. FORO COMPETENTE E LEGGE APPLICABILE
</h3>
<p style="font-size: 11.5px; line-height: 1.6; text-align: justify;">
  Il presente accordo è regolato dalla legge applicabile alla sede legale dello Studio. Per ogni eventuale controversia sarà competente in via esclusiva il Foro della sede legale dello Studio.
</p>

<div style="margin-top: 40px; display: flex; justify-content: space-between; page-break-inside: avoid;">
  <div style="width: 45%; text-align: center; border-top: 1px dashed #94a3b8; padding-top: 8px; font-size: 11px;">
    <strong>Per Lo Studio:</strong><br/>
    {{studio.ragione_sociale}}<br/>
    <span style="color: #64748b; font-size: 10px;">(Firma Autorizzata)</span><br/>
    {{firma_studio}}
  </div>
  <div style="width: 45%; text-align: center; border-top: 1px dashed #94a3b8; padding-top: 8px; font-size: 11px;">
    <strong>Per Il Cliente Committente:</strong><br/>
    {{cliente.referente}}<br/>
    <span style="color: #64748b; font-size: 10px;">(Firma del cliente)</span><br/>
    {{firma_cliente}}
  </div>
</div>
`;
