\set ON_ERROR_STOP on
CREATE EXTENSION "uuid-ossp";
CREATE EXTENSION "unaccent";
CREATE EXTENSION "cube";
CREATE EXTENSION "earthdistance";
CREATE EXTENSION "pg_trgm";
CREATE EXTENSION "vector";

CREATE TABLE smart_search (id int PRIMARY KEY, embedding halfvec(512) NOT NULL);
INSERT INTO smart_search
SELECT id, (SELECT array_agg(random() + id * dimension * 0) FROM generate_series(1, 512) dimension)::real[]::halfvec(512)
FROM generate_series(1, 2000) id;
CREATE INDEX clip_index ON smart_search USING hnsw (embedding halfvec_cosine_ops) WITH (ef_construction = 300, m = 16);
ANALYZE smart_search;

SET enable_seqscan = off;
EXPLAIN SELECT id FROM smart_search ORDER BY embedding <=> (SELECT embedding FROM smart_search WHERE id = 42) LIMIT 1;

DO $$
DECLARE nearest int;
BEGIN
  SELECT id INTO nearest FROM smart_search
  ORDER BY embedding <=> (SELECT embedding FROM smart_search WHERE id = 42) LIMIT 1;
  IF nearest <> 42 THEN
    RAISE EXCEPTION 'similarity search returned % instead of 42', nearest;
  END IF;
END $$;

SELECT extname, extversion FROM pg_extension ORDER BY extname;
