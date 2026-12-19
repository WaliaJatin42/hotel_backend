export async function nextDocumentNumber(client, hotelId, docType, period) {
  const { rows } = await client.query(
    `INSERT INTO document_counters (hotel_id, doc_type, period, last_number)
     VALUES ($1, $2, $3, 1)
     ON CONFLICT (hotel_id, doc_type, period)
     DO UPDATE SET last_number = document_counters.last_number + 1
     RETURNING last_number`,
    [hotelId, docType, period]
  );
  return rows[0].last_number;
}

export function formatDocumentNumber(docType, period, seq, pad = 4) {
  return `${docType}-${period}-${String(seq).padStart(pad, '0')}`;
}
