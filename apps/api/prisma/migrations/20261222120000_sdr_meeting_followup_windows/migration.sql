-- Reuniões das 08:30 às 18:00 e follow-ups das 08:00 às 20:00 (pedido do gestor em 22/12/2026).
-- Só altera a configuração já salva; instalações novas recebem os mesmos valores como padrão.
UPDATE "Setting"
SET value = value || '{"meetingStart":"08:30","meetingEnd":"18:00","followUpStart":"08:00","followUpEnd":"20:00","followUpWeekdays":[1,2,3,4,5]}'::jsonb,
    "updatedAt" = now()
WHERE key = 'sdr';
