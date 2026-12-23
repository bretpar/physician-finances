DROP INDEX IF EXISTS public.planner_conversions_unique_bonus_event;

CREATE UNIQUE INDEX IF NOT EXISTS planner_conversions_unique_bonus_occurrence
  ON public.planner_conversions (bonus_event_id, occurrence_date)
  WHERE bonus_event_id IS NOT NULL;