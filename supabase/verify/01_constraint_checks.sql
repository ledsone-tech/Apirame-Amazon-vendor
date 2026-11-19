\set ON_ERROR_STOP off
-- seed a user + batch + two lines
insert into auth.users (id) values ('11111111-1111-1111-1111-111111111111');
insert into app_user (id,email,display_name,role) values
 ('11111111-1111-1111-1111-111111111111','a@b.c','Op','operator');
insert into po_batch (market,po_type,source_filename,source_sha256,header,line_count,uploaded_by)
 values ('UK','Weekly','f.csv', repeat('a',64), '["PO"]'::jsonb, 2,
         '11111111-1111-1111-1111-111111111111');
insert into po_line (batch_id,row_ordinal,raw,po,asin,amazon_fc,fc_code,external_id,expected_qty,unit_cost,currency_code)
 values (1,1,'{}'::jsonb,'PO1','B01','EMA1 - Derby','EMA1','5060998962044',10,1.5,'GBP'),
        (1,2,'{}'::jsonb,'PO1','B01','NCL2 - Stockton','NCL2','5060998962044',10,1.5,'GBP');

\echo '--- TEST 1: two lines with the SAME PO+ASIN coexist (the D1 case) ---'
select count(*) as same_po_asin_lines from po_line where po='PO1' and asin='B01';

\echo '--- TEST 2: duplicate (batch,row_ordinal) is REJECTED ---'
insert into po_line (batch_id,row_ordinal,raw,po,asin,amazon_fc,fc_code,external_id,expected_qty,unit_cost,currency_code)
 values (1,1,'{}'::jsonb,'X','Y','Z','Z','1',1,1,'GBP');

\echo '--- TEST 3: each line gets its OWN decision (D1 fixed) ---'
insert into line_decision (po_line_id,send_qty,updated_by) values
 (1, 4, '11111111-1111-1111-1111-111111111111'),
 (2, 7, '11111111-1111-1111-1111-111111111111');
select po_line_id, send_qty from line_decision order by po_line_id;

\echo '--- TEST 4: editing an imported po_line is REJECTED ---'
update po_line set expected_qty = 999 where id = 1;

\echo '--- TEST 5: re-uploading the same file is REJECTED (idempotent import) ---'
insert into po_batch (market,po_type,source_filename,source_sha256,header,line_count,uploaded_by)
 values ('UK','Weekly','f.csv', repeat('a',64), '["PO"]'::jsonb, 2,
         '11111111-1111-1111-1111-111111111111');

\echo '--- TEST 6: Keep/Cut is scoped to the batch (D7 fixed) ---'
insert into fc_decision (batch_id,fc_code,decision,updated_by) values
 (1,'EMA1','cut','11111111-1111-1111-1111-111111111111');
select batch_id, fc_code, decision from fc_decision;

\echo '--- TEST 7: audit rows were written by triggers, not by the client ---'
select entity, action, count(*) from audit_event group by 1,2 order by 1,2;

\echo '--- TEST 8: version bumps on update ---'
update line_decision set send_qty = 5 where po_line_id = 1;
select po_line_id, send_qty, version from line_decision where po_line_id = 1;

\echo '--- TEST 9: audit_event cannot be edited ---'
update audit_event set action = 'TAMPERED' where id = 1;

\echo '--- TEST 10: negative send_qty is REJECTED ---'
insert into line_decision (po_line_id,send_qty,updated_by) values
 (2, -1, '11111111-1111-1111-1111-111111111111')
 on conflict (po_line_id) do update set send_qty = -1;

\echo '--- TEST 11: RLS is enabled on every application table ---'
select count(*) filter (where rowsecurity) as rls_on,
       count(*) as total
from pg_tables where schemaname='public';

\echo '--- TEST 12: mapping_resolved view is queryable ---'
select count(*) as rows from mapping_resolved;
