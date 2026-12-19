-- The database itself keeps the seat counters, so the CHECK constraints hold whatever the code does.
CREATE FUNCTION count_seats() RETURNS trigger AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'UPDATE') THEN
    UPDATE centre_shifts SET allocated = allocated - 1, scribe_allocated = scribe_allocated - OLD.scribe::int
      WHERE centre_id = OLD.centre_id AND shift = OLD.shift;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    UPDATE centre_shifts SET allocated = allocated + 1, scribe_allocated = scribe_allocated + NEW.scribe::int
      WHERE centre_id = NEW.centre_id AND shift = NEW.shift AND NEW.seat_no BETWEEN 1 AND capacity;
    IF NOT FOUND THEN RAISE EXCEPTION 'no such seat % at % shift %', NEW.seat_no, NEW.centre_id, NEW.shift; END IF;
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER allocations_count AFTER INSERT OR UPDATE OR DELETE ON allocations FOR EACH ROW EXECUTE FUNCTION count_seats();
