package voting_test

// B2 Task 7 — the overlay CHECK constraints executed against a real Postgres.
//
// The text spec (`frontend-web/tests/unit/contests/overlay-migration.spec.ts`) proves the
// sentences are in the migration file; the scratch replay proved the chain reaches
// 20272400000000 and that each rule fires with the constraint's own name. What belongs here is
// the one thing only this suite can catch: a constraint that fights the code the studio
// actually writes. `toOverlayRow` (src/server/template-studio/overlays.ts:201-214) stores the
// validated values verbatim, so if any editor-legal shape sat outside a CHECK, every save and
// every duplicate would fail in production while every unit test stayed green.
//
// Deliberate choice, because it changes what a local run means: this suite does NOT check
// whether the migration is applied and skip when it is not. A developer whose database lacks
// 20272400000000 gets `the insert was accepted; want SQLSTATE 23514 from
// template_text_overlays_color_check`, which is the truth about their database and names the
// thing to fix; a silent skip would let the suite stop verifying anything. CI is the case that
// matters: `_reusable-go-verify.yml:81` runs `make migrate-up` over the whole chain before
// `go test ./...`, so the constraints exist there by construction.
//
// Fixture rule, same as the studio suite: rows are seeded through `newStudioTemplate`, whose
// `t.Cleanup` deletes the template and lets the overlays cascade (`template_id … ON DELETE
// CASCADE`, 20260405700000:137), so a killed run leaves nothing behind.

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// overlayInsert tries to store one overlay with the columns the studio's writer sends. Every
// refusal assertion goes through it, so a change to the insert shape cannot quietly turn a
// real test into a test of a different statement.
func overlayInsert(ctx context.Context, pool *pgxpool.Pool, templateID, label, fieldType, content string, fontSize int, weight, color string) error {
	_, err := pool.Exec(ctx, `
		insert into public.template_text_overlays
			(template_id, label, field_type, content, x, y, font_size, font_weight, color, z_index)
		values ($1, $2, $3, $4, 12, 34, $5, $6, $7, 10)`,
		templateID, label, fieldType, content, fontSize, weight, color)
	return err
}

// requireRefused asserts the insert failed with the constraint the migration names. Checking
// the constraint name, not just 23514, is the point: an unrelated CHECK firing would be a
// green test that proves the wrong rule.
func requireRefused(t *testing.T, err error, wantConstraint string) {
	t.Helper()
	if err == nil {
		t.Fatalf("the insert was accepted; want SQLSTATE 23514 from %s", wantConstraint)
	}
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) {
		t.Fatalf("error = %v (%T), want *pgconn.PgError", err, err)
	}
	if pgErr.Code != "23514" {
		t.Fatalf("sqlstate = %s (%s), want 23514 check_violation", pgErr.Code, pgErr.Message)
	}
	if pgErr.ConstraintName != wantConstraint {
		t.Fatalf("constraint = %q, want %q — message was %q", pgErr.ConstraintName, wantConstraint, pgErr.Message)
	}
}

func requireAccepted(t *testing.T, err error, what string) {
	t.Helper()
	if err != nil {
		t.Fatalf("%s: want it accepted (the editor writes this), got %v", what, err)
	}
}

// The positive control first: the exact row `toOverlayRow` produces for a default caption. If
// this fails, every refusal below is meaningless.
func TestLiveDB_TemplateOverlayRules_StudioWriterShapeIsAccepted(t *testing.T) {
	pool := votingPool(t)
	ctx := context.Background()
	tpl := newStudioTemplate(t, ctx, pool, "", false)

	requireAccepted(t, overlayInsert(ctx, pool, tpl, "Name", "contestant_name", "Ada", 48, "bold", "#1a1a1a"),
		"the shape src/server/template-studio/overlays.ts stores")

	var label, fieldType, content, weight, color string
	var x, y, fontSize, zIndex int
	if err := pool.QueryRow(ctx, `
		select label, field_type, content, font_weight, color, x, y, font_size, z_index
		  from public.template_text_overlays where template_id = $1`, tpl).
		Scan(&label, &fieldType, &content, &weight, &color, &x, &y, &fontSize, &zIndex); err != nil {
		t.Fatalf("read back the stored overlay: %v", err)
	}
	// Read back rather than trust the insert: a CHECK cannot rewrite a value, but a column
	// default could, and `font_weight = 'bold'` arriving as 'normal' would silently change
	// every caption in the render.
	if label != "Name" || fieldType != "contestant_name" || content != "Ada" ||
		weight != "bold" || color != "#1a1a1a" || fontSize != 48 || x != 12 || y != 34 || zIndex != 10 {
		t.Fatalf("stored row = (%q,%q,%q,%q,%q,size %d,%d,%d,z %d), want the values sent",
			label, fieldType, content, weight, color, fontSize, x, y, zIndex)
	}
}

func TestLiveDB_TemplateOverlayRules_RefusesColorsTheCompositorCannotInterpolate(t *testing.T) {
	pool := votingPool(t)
	ctx := context.Background()
	tpl := newStudioTemplate(t, ctx, pool, "", false)

	// Each of these is storable under the bare TEXT column 20260405700000 created, and each is
	// a value `imageCompositor.ts` refuses to interpolate, so it renders as the default white
	// while the studio shows the author's colour. The constraint exists to make that state
	// unrepresentable rather than debuggable.
	for _, bad := range []string{"#FFF", "white", "#FFFFFF80", "#GGGGGG", "#1a1a1", ""} {
		requireRefused(t, overlayInsert(ctx, pool, tpl, "C", "custom", "x", 24, "bold", bad),
			"template_text_overlays_color_check")
	}
	// Both cases are legal: the column has always held them and the renderer uppercases.
	requireAccepted(t, overlayInsert(ctx, pool, tpl, "Upper", "custom", "x", 24, "bold", "#FFD166"), "upper-case hex")
	requireAccepted(t, overlayInsert(ctx, pool, tpl, "Lower", "custom", "x", 24, "bold", "#ffd166"), "lower-case hex")
}

func TestLiveDB_TemplateOverlayRules_RefusesFieldTypeWeightAndBounds(t *testing.T) {
	pool := votingPool(t)
	ctx := context.Background()
	tpl := newStudioTemplate(t, ctx, pool, "", false)

	// An unknown field_type is the quietest of the three: the resolver draws it as custom and
	// the studio labels it by name, so the row looks correct until a caption that should follow
	// the contest title does not.
	for _, bad := range []string{"sponsor", "contest_tile", "CONTEST_TITLE", ""} {
		requireRefused(t, overlayInsert(ctx, pool, tpl, "L", bad, "x", 24, "bold", "#FFFFFF"),
			"template_text_overlays_field_type_check")
	}
	// A numeric CSS weight is a reasonable thing to type into a SQL console. The compositor's
	// type declares two values, so anything else renders bold and reads as a bug elsewhere.
	for _, bad := range []string{"600", "medium", "BOLD", ""} {
		requireRefused(t, overlayInsert(ctx, pool, tpl, "L", "custom", "x", 24, bad, "#FFFFFF"),
			"template_text_overlays_font_weight_check")
	}
	for _, bad := range []string{"", strings.Repeat("l", 121)} {
		requireRefused(t, overlayInsert(ctx, pool, tpl, bad, "custom", "x", 24, "bold", "#FFFFFF"),
			"template_text_overlays_label_length_check")
	}
	requireRefused(t, overlayInsert(ctx, pool, tpl, "L", "custom", strings.Repeat("c", 501), 24, "bold", "#FFFFFF"),
		"template_text_overlays_content_length_check")
	for _, size := range []int{0, -4, 1001} {
		requireRefused(t, overlayInsert(ctx, pool, tpl, "L", "custom", "x", size, "bold", "#FFFFFF"),
			"template_text_overlays_font_size_check")
	}
}

// The relationship the migration's whole argument rests on, asserted against the database
// rather than against the comment: every value the editor's own ceilings allow has to be
// storable, and the database's bounds have to sit outside them. 8 and 240 are
// OVERLAY_LIMITS.fontSizeMin/Max; 120 is contentMaxChars. If a later task moves an editor
// limit past one of these numbers, the text spec goes red first — this is the second net, and
// the one that runs against a real engine.
func TestLiveDB_TemplateOverlayRules_KeepsTheEditorStrictlyInsideTheDatabase(t *testing.T) {
	pool := votingPool(t)
	ctx := context.Background()
	tpl := newStudioTemplate(t, ctx, pool, "", false)

	edge := func(what string, label, content string, size int) {
		t.Helper()
		requireAccepted(t, overlayInsert(ctx, pool, tpl, label, "custom", content, size, "bold", "#FFFFFF"), what)
	}
	edge("the editor's smallest font size", "S", "x", 8)
	edge("the editor's largest font size", "L", "x", 240)
	edge("the database's own font-size floor", "D", "x", 1)
	edge("the database's own font-size ceiling", "U", "x", 1000)
	edge("the editor's content cap", "C", strings.Repeat("c", 120), 24)
	edge("the database's content cap", "K", strings.Repeat("k", 500), 24)
	edge("the editor's label cap", strings.Repeat("l", 60), "x", 24)
	edge("the database's label cap", strings.Repeat("m", 120), "x", 24)
}

// D1's duplicate path is the first caller that copies these rows, and the constraint applies
// to the copy because an INSERT is an INSERT even when its values came from a readable row.
// If the copied column list ever dropped `color`, the copy would store the column default
// ('#FFFFFF') instead of the author's colour and nothing else would notice.
func TestLiveDB_TemplateOverlayRules_DuplicateCopiesTheOverlayItIsValidates(t *testing.T) {
	pool := votingPool(t)
	ctx := context.Background()
	tpl := newStudioTemplate(t, ctx, pool, "", true)

	if err := overlayInsert(ctx, pool, tpl, "Name", "contestant_name", "Ada", 48, "bold", "#1a1a1a"); err != nil {
		t.Fatalf("seed a valid overlay: %v", err)
	}

	var raw []byte
	if err := pool.QueryRow(ctx, "select duplicate_contest_template($1::uuid, null)::text", tpl).Scan(&raw); err != nil {
		t.Fatalf("duplicate_contest_template: %v", err)
	}
	var got map[string]any
	if e := json.Unmarshal(raw, &got); e != nil {
		t.Fatalf("duplicate returned non-jsonb %q: %v", string(raw), e)
	}
	fresh, _ := got["template_id"].(string)
	if fresh == "" || fresh == tpl {
		t.Fatalf("template_id = %v, want a new id distinct from %s", got["template_id"], tpl)
	}
	if got["overlay_count"] != float64(1) {
		t.Fatalf("overlay_count = %v, want 1 — the copy is what the constraint is being proved against", got["overlay_count"])
	}

	var color, fieldType, content, label string
	var fontSize int
	if err := pool.QueryRow(ctx, `
		select color, field_type, content, label, font_size
		  from public.template_text_overlays where template_id = $1`, fresh).
		Scan(&color, &fieldType, &content, &label, &fontSize); err != nil {
		t.Fatalf("read the copied overlay: %v", err)
	}
	if color != "#1a1a1a" || fieldType != "contestant_name" || content != "Ada" || label != "Name" || fontSize != 48 {
		t.Fatalf("copied overlay = (color %q, field_type %q, content %q, label %q, size %d), want the source's values",
			color, fieldType, content, label, fontSize)
	}
}
