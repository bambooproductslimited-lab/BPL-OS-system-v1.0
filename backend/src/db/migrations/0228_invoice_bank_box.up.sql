-- Invoices now print the bank account from Billing settings (How clients pay)
-- in a box at their foot. The account the system was first set up with was a
-- made-up example (Ghana Commercial Bank 1021304050607, MTN 024 700 1122):
-- where it is still there, it is cleared, so no invoice ever tells a client
-- to pay into it. Anything the company has typed in itself is left alone.
UPDATE settings
   SET commercial = jsonb_set(commercial, '{paymentDetails}',
         (commercial->'paymentDetails') || '{"bankName":"","accountName":"","accountNumber":"","branch":"","swift":""}'::jsonb)
 WHERE id = 1
   AND commercial->'paymentDetails'->>'accountNumber' = '1021304050607'
   AND commercial->'paymentDetails'->>'bankName' = 'Ghana Commercial Bank';
UPDATE settings
   SET commercial = jsonb_set(commercial, '{paymentDetails}',
         (commercial->'paymentDetails') || '{"momoProvider":"","momoNumber":""}'::jsonb)
 WHERE id = 1
   AND commercial->'paymentDetails'->>'momoNumber' = '024 700 1122';
