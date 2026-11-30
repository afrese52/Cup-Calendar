-- Temporary failure probe for the required migration-check merge gate.
SELECT * FROM public.cupcal_intentionally_missing_merge_gate_table;
