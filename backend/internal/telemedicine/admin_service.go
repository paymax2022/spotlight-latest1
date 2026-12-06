package telemedicine

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"spotlight/backend/go-common/ginutil"
	"spotlight/backend/go-common/httperr"
	"spotlight/backend/internal/doctor"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

const keyError = "error"

// admin_service.go — TELEMEDICINE-004: admin console backend. Additive to
// service.go; does not change any member-facing method's behavior or SQL.

// AuditWriter is the audit-trail sink for admin actions on this module. The
// concrete implementation reused here is doctor.Repository.InsertAudit (writes
// into doctor_compliance_audit) — the SAME mechanism the doctor module's own
// MDCN review console (backend/internal/app/health_doctor_mdcn_routes.go,
// doctor/service_mdcn_review.go) already uses for
// "doctor.mdcn.verification.decided". Reusing it here (instead of inventing a
// telemedicine-scoped audit table) keeps every MDCN decision — however the
// admin reached it — in one queryable trail. Defined as an interface, not a
// direct doctor.Repository dependency, so this package stays unit-testable
// without a DB and doesn't hard-wire to doctor's concrete type.
type AuditWriter interface {
	InsertAudit(ctx context.Context, userID, action, entityType, entityID, idemKey string, detail any) error
}

// WithAudit wires the audit sink for admin verify decisions. Unwired (nil), a
// verify decision still succeeds but the audit row is skipped — logged loudly
// rather than failing the request, since the write itself already happened.
func (s *Service) WithAudit(a AuditWriter) *Service {
	s.audit = a
	return s
}

// GetAdminDashboard returns platform-wide KPIs for the admin console.
func (s *Service) GetAdminDashboard(ctx context.Context) (*AdminDashboard, error) {
	var totalDoctors int
	if err := s.db.QueryRow(ctx, `SELECT COUNT(*) FROM doctors`).Scan(&totalDoctors); err != nil {
		return nil, fmt.Errorf("telemedicine: count doctors: %w", err)
	}

	// Pending = the doctor's MOST RECENT verification row (by created_at) is
	// 'pending' or 'needs_info'. A doctor with NO verification row at all is not
	// counted here — that is an "unsubmitted" doctor, a distinct population the
	// dashboard does not currently surface (documented, not fabricated as zero
	// pending-review work).
	var pending int
	const pendingQ = `
		SELECT COUNT(*) FROM (
			SELECT DISTINCT ON (user_id) user_id, status
			FROM doctor_verifications
			ORDER BY user_id, created_at DESC
		) latest
		WHERE latest.status IN ('pending', 'needs_info')`
	if err := s.db.QueryRow(ctx, pendingQ).Scan(&pending); err != nil {
		return nil, fmt.Errorf("telemedicine: count pending verifications: %w", err)
	}

	var approved int
	const approvedQ = `
		SELECT COUNT(*) FROM (
			SELECT DISTINCT ON (user_id) user_id, status
			FROM doctor_verifications
			ORDER BY user_id, created_at DESC
		) latest
		WHERE latest.status = 'approved'`
	if err := s.db.QueryRow(ctx, approvedQ).Scan(&approved); err != nil {
		return nil, fmt.Errorf("telemedicine: count approved verifications: %w", err)
	}

	var apptsThisWeek int
	if err := s.db.QueryRow(ctx, `
		SELECT COUNT(*) FROM appointments
		WHERE created_at >= NOW() - INTERVAL '7 days'`).Scan(&apptsThisWeek); err != nil {
		return nil, fmt.Errorf("telemedicine: count appointments this week: %w", err)
	}

	// Platform revenue = 15% commission leg + the ADR-044 booking fee leg, per
	// completed appointment in the trailing 7 days. Matches CompleteAppointment's
	// real settlement.Split algebra exactly:
	//   platform = base*0.15 + serviceFee = fee_kobo*15/100 + platform_fee_kobo
	// Pure integer arithmetic — no float, no numeric-typed division — so this can
	// never silently zero out the way TELEMEDICINE-002's `fee_kobo * 0.85` did.
	var revenue int64
	const revenueQ = `
		SELECT COALESCE(SUM((fee_kobo * 15 / 100) + COALESCE(platform_fee_kobo, 0)), 0)
		FROM appointments
		WHERE status = 'completed'
		  AND created_at >= NOW() - INTERVAL '7 days'`
	if err := s.db.QueryRow(ctx, revenueQ).Scan(&revenue); err != nil {
		return nil, fmt.Errorf("telemedicine: compute platform revenue: %w", err)
	}

	d := &AdminDashboard{
		TotalDoctors:            totalDoctors,
		DoctorsPendingApproval:  pending,
		DoctorsApproved:         approved,
		AppointmentsThisWeek:    apptsThisWeek,
		PlatformRevenueKoboWeek: revenue,
		Specialties:             []AdminSpecialtyStat{},
		Activity:                []AdminActivity{},
	}

	const throughputQ = `
		SELECT
		  COUNT(*) FILTER (WHERE scheduled_at >= date_trunc('day', NOW()) AND scheduled_at < date_trunc('day', NOW()) + INTERVAL '1 day'),
		  COUNT(*) FILTER (WHERE status IN ('booked', 'confirmed')),
		  COUNT(*) FILTER (WHERE status = 'completed' AND created_at >= NOW() - INTERVAL '30 days'),
		  COUNT(*) FILTER (WHERE status = 'cancelled' AND created_at >= NOW() - INTERVAL '30 days'),
		  COALESCE(SUM((fee_kobo * 15 / 100) + COALESCE(platform_fee_kobo, 0))
		    FILTER (WHERE status = 'completed' AND created_at >= NOW() - INTERVAL '30 days'), 0)
		FROM appointments`
	if err := s.db.QueryRow(ctx, throughputQ).Scan(
		&d.ConsultationsToday, &d.ConsultationsOpen, &d.ConsultationsCompleted30d,
		&d.Cancellations30d, &d.PlatformRevenueKobo30d); err != nil {
		return nil, fmt.Errorf("telemedicine: consultation throughput: %w", err)
	}

	if err := s.db.QueryRow(ctx, `
		SELECT COALESCE(ROUND(AVG(rating)::numeric, 2), 0)::float8
		FROM telemedicine_reviews WHERE NOT is_hidden`).Scan(&d.AvgRating); err != nil {
		return nil, fmt.Errorf("telemedicine: average rating: %w", err)
	}

	if err := s.db.QueryRow(ctx, `
		SELECT COUNT(*) FROM prescriptions WHERE issued_at >= NOW() - INTERVAL '30 days'`).Scan(&d.PrescriptionsIssued30d); err != nil {
		return nil, fmt.Errorf("telemedicine: prescriptions issued: %w", err)
	}

	specRows, err := s.db.Query(ctx, `
		SELECT dr.specialty, COUNT(DISTINCT dr.id),
		       COUNT(a.id) FILTER (WHERE a.created_at >= NOW() - INTERVAL '30 days')
		FROM doctors dr
		LEFT JOIN appointments a ON a.doctor_id = dr.id
		GROUP BY dr.specialty
		ORDER BY 3 DESC, 2 DESC, dr.specialty
		LIMIT 12`)
	if err != nil {
		return nil, fmt.Errorf("telemedicine: specialty breakdown: %w", err)
	}
	defer specRows.Close()
	for specRows.Next() {
		var sp AdminSpecialtyStat
		if err := specRows.Scan(&sp.Name, &sp.Clinicians, &sp.Consultations30d); err != nil {
			return nil, fmt.Errorf("telemedicine: scan specialty: %w", err)
		}
		d.Specialties = append(d.Specialties, sp)
	}
	if err := specRows.Err(); err != nil {
		return nil, err
	}

	actRows, err := s.db.Query(ctx, `
		SELECT a.id::text, a.status, COALESCE(a.doctor_name, dr.name, 'a clinician'), COALESCE(a.ref, ''), a.created_at
		FROM appointments a
		LEFT JOIN doctors dr ON dr.id = a.doctor_id
		ORDER BY a.created_at DESC
		LIMIT 10`)
	if err != nil {
		return nil, fmt.Errorf("telemedicine: recent activity: %w", err)
	}
	defer actRows.Close()
	for actRows.Next() {
		var act AdminActivity
		var status, doctor string
		if err := actRows.Scan(&act.ID, &status, &doctor, &act.Ref, &act.CreatedAt); err != nil {
			return nil, fmt.Errorf("telemedicine: scan activity: %w", err)
		}
		act.Kind = "consultation_" + status
		act.Label = "Consultation with " + doctor + " " + status
		d.Activity = append(d.Activity, act)
	}
	if err := actRows.Err(); err != nil {
		return nil, err
	}
	return d, nil
}

// ListAdminDoctors returns the FULL doctor roster (not availability-filtered,
// unlike ListDoctors), each joined with its most-recent doctor_verifications row.
func (s *Service) ListAdminDoctors(ctx context.Context, q AdminDoctorListQuery) ([]AdminDoctor, int, error) {
	limit, offset := q.Limit, q.Offset
	if limit <= 0 || limit > 200 {
		limit = 20
	}
	if offset < 0 {
		offset = 0
	}

	var total int
	if err := s.db.QueryRow(ctx, `SELECT COUNT(*) FROM doctors`).Scan(&total); err != nil {
		return nil, 0, fmt.Errorf("telemedicine: count doctors: %w", err)
	}

	const listQ = `
		SELECT d.id, d.user_id, d.name, d.specialty, d.consult_fee_kobo,
		       d.is_available, d.is_online, d.created_at,
		       v.id, v.status, v.mdcn_number, v.submitted_at, v.reviewed_at, v.rejection_reason,
		       COALESCE((SELECT ROUND(AVG(r.rating)::numeric, 2) FROM telemedicine_reviews r
		                 WHERE r.doctor_id = d.id AND NOT r.is_hidden), 0)::float8,
		       (SELECT COUNT(*) FROM telemedicine_reviews r WHERE r.doctor_id = d.id AND NOT r.is_hidden),
		       (SELECT COUNT(*) FROM appointments a WHERE a.doctor_id = d.id AND a.status = 'completed')
		FROM doctors d
		LEFT JOIN LATERAL (
			SELECT id, status, mdcn_number, submitted_at, reviewed_at, rejection_reason
			FROM doctor_verifications
			WHERE user_id = d.user_id
			ORDER BY created_at DESC
			LIMIT 1
		) v ON true
		WHERE ($1::text IS NULL OR v.status = $1)
		ORDER BY d.created_at DESC
		LIMIT $2 OFFSET $3`
	var statusFilter *string
	if q.Status != "" {
		statusFilter = &q.Status
	}
	rows, err := s.db.Query(ctx, listQ, statusFilter, limit, offset)
	if err != nil {
		return nil, 0, fmt.Errorf("telemedicine: list admin doctors: %w", err)
	}
	defer rows.Close()

	items := make([]AdminDoctor, 0)
	for rows.Next() {
		var it AdminDoctor
		if err := rows.Scan(&it.ID, &it.UserID, &it.Name, &it.Specialty, &it.ConsultFeeKobo,
			&it.IsAvailable, &it.IsOnline, &it.CreatedAt,
			&it.VerificationID, &it.VerificationStatus, &it.MDCNNumber, &it.SubmittedAt,
			&it.ReviewedAt, &it.RejectionReason,
			&it.Rating, &it.ReviewsCount, &it.ConsultationsTotal); err != nil {
			return nil, 0, fmt.Errorf("telemedicine: scan admin doctor row: %w", err)
		}
		items = append(items, it)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, fmt.Errorf("telemedicine: iterate admin doctors: %w", err)
	}

	// When filtering by verification status, `total` above (all doctors) is
	// misleading as a page count; recompute it under the same filter.
	if statusFilter != nil {
		const filteredCountQ = `
			SELECT COUNT(*) FROM doctors d
			LEFT JOIN LATERAL (
				SELECT status FROM doctor_verifications
				WHERE user_id = d.user_id ORDER BY created_at DESC LIMIT 1
			) v ON true
			WHERE v.status = $1`
		if err := s.db.QueryRow(ctx, filteredCountQ, *statusFilter).Scan(&total); err != nil {
			return nil, 0, fmt.Errorf("telemedicine: count filtered admin doctors: %w", err)
		}
	}

	return items, total, nil
}

// ListAdminAppointments returns the SYSTEM-WIDE appointment list (not scoped to
// any single caller, unlike ListMyAppointments), optionally filtered by status
// and a [from, to) scheduled_at window.
func (s *Service) ListAdminAppointments(ctx context.Context, q AdminAppointmentListQuery) ([]AdminAppointment, int, error) {
	limit, offset := q.Limit, q.Offset
	if limit <= 0 || limit > 200 {
		limit = 20
	}
	if offset < 0 {
		offset = 0
	}

	var fromT, toT *time.Time
	if q.From != "" {
		t, err := time.Parse(time.RFC3339, q.From)
		if err != nil {
			return nil, 0, fmt.Errorf("telemedicine: invalid from date: %w", err)
		}
		fromT = &t
	}
	if q.To != "" {
		t, err := time.Parse(time.RFC3339, q.To)
		if err != nil {
			return nil, 0, fmt.Errorf("telemedicine: invalid to date: %w", err)
		}
		toT = &t
	}
	var status *string
	if q.Status != "" {
		status = &q.Status
	}
	// search matches an id/ref prefix or a doctor-name substring; LIKE
	// metacharacters are escaped so user input is matched literally.
	var search *string
	if t := strings.TrimSpace(q.Search); t != "" {
		if len(t) > 100 {
			return nil, 0, errors.New("telemedicine: search is too long")
		}
		esc := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(t)
		search = &esc
	}

	const where = `
		WHERE ($1::text IS NULL OR a.status = $1)
		  AND ($2::timestamptz IS NULL OR a.scheduled_at >= $2)
		  AND ($3::timestamptz IS NULL OR a.scheduled_at < $3)
		  AND ($6::text IS NULL OR a.id::text ILIKE $6 || '%' OR COALESCE(a.ref, '') ILIKE $6 || '%'
		       OR COALESCE(d.name, '') ILIKE '%' || $6 || '%')`
	countQ := `SELECT COUNT(*) FROM appointments a LEFT JOIN doctors d ON d.id = a.doctor_id` +
		strings.ReplaceAll(where, "$6", "$4")
	var total int
	if err := s.db.QueryRow(ctx, countQ, status, fromT, toT, search).Scan(&total); err != nil {
		return nil, 0, fmt.Errorf("telemedicine: count admin appointments: %w", err)
	}

	listQ := `
		SELECT a.id, a.patient_id, a.doctor_id, COALESCE(d.name, ''), a.scheduled_at,
		       a.status, a.fee_kobo, COALESCE(a.platform_fee_kobo, 0),
		       COALESCE(NULLIF(a.total_kobo, 0), a.fee_kobo), a.created_at,
		       COALESCE(NULLIF(a.doctor_specialty, ''), d.specialty, ''),
		       EXISTS (SELECT 1 FROM prescriptions p WHERE p.appointment_id = a.id),
		       a.consultation_type
		FROM appointments a
		LEFT JOIN doctors d ON d.id = a.doctor_id` + where + `
		ORDER BY a.created_at DESC, a.id
		LIMIT $4 OFFSET $5`
	rows, err := s.db.Query(ctx, listQ, status, fromT, toT, limit, offset, search)
	if err != nil {
		return nil, 0, fmt.Errorf("telemedicine: list admin appointments: %w", err)
	}
	defer rows.Close()

	items := make([]AdminAppointment, 0)
	for rows.Next() {
		var it AdminAppointment
		if err := rows.Scan(&it.ID, &it.PatientID, &it.DoctorID, &it.DoctorName, &it.ScheduledAt,
			&it.Status, &it.FeeKobo, &it.PlatformFeeKobo, &it.TotalKobo, &it.CreatedAt,
			&it.Specialty, &it.PrescriptionIssued, &it.ConsultationType); err != nil {
			return nil, 0, fmt.Errorf("telemedicine: scan admin appointment row: %w", err)
		}
		items = append(items, it)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, fmt.Errorf("telemedicine: iterate admin appointments: %w", err)
	}

	return items, total, nil
}

// adminVerifyTransitions mirrors doctor/service_mdcn_review.go's canDoctorVerif —
// the SAME status machine the doctor module's own MDCN review console enforces.
// This admin console additionally allows 'unsubmitted' as a source state: unlike
// the doctor-module review queue (which only ever sees rows the doctor already
// submitted), a telemedicine admin may need to record an out-of-band MDCN
// decision for a doctor who registered before submitting in-app documents.
var adminVerifyTransitions = map[string]map[string]bool{
	"unsubmitted": {"approved": true, "rejected": true},
	"pending":     {"approved": true, "rejected": true},
	"needs_info":  {"approved": true, "rejected": true},
	"approved":    {},
	"rejected":    {},
}

func canAdminVerify(from, to string) bool {
	if from == to {
		return false
	}
	nx, ok := adminVerifyTransitions[from]
	return ok && nx[to]
}

// ErrVerifyReasonRequired is returned when a reject decision omits a reason.
var ErrVerifyReasonRequired = errors.New("telemedicine: reason is required to reject")

// ErrVerifyIllegalTransition guards the verification status SM.
var ErrVerifyIllegalTransition = errors.New("telemedicine: illegal verification transition")

// VerifyDoctor records an admin's MDCN approve/reject decision for a doctor,
// writing/updating the SAME doctor_verifications row the doctor module's own
// review console reads (see doctor/repository_mdcn_review.go DecideMDCN for the
// column set this mirrors), then writes an audit trail row via s.audit.
func (s *Service) VerifyDoctor(ctx context.Context, reviewerID, doctorUserID string, req AdminVerifyDoctorRequest) (*AdminDoctor, error) {
	if req.Decision == "rejected" && req.Reason == "" {
		return nil, ErrVerifyReasonRequired
	}
	// Object-level authZ: mirrors doctor/service_mdcn_review.go's self-approval
	// block — a doctor can never verify themselves, even via the admin console.
	if reviewerID == doctorUserID {
		return nil, errors.New("telemedicine: a doctor may not verify their own MDCN status")
	}

	var doctorExists bool
	if err := s.db.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM doctors WHERE user_id=$1)`, doctorUserID).
		Scan(&doctorExists); err != nil {
		return nil, fmt.Errorf("telemedicine: check doctor exists: %w", err)
	}
	if !doctorExists {
		return nil, errors.New("telemedicine: doctor not found")
	}

	var verifID, curStatus string
	err := s.db.QueryRow(ctx, `
		SELECT id, status FROM doctor_verifications
		WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`, doctorUserID).
		Scan(&verifID, &curStatus)

	var reasonPtr *string
	if req.Reason != "" {
		reasonPtr = &req.Reason
	}

	wasNoop := false
	switch {
	case err == nil:
		if curStatus == req.Decision {
			// Idempotent no-op: repeating the same terminal decision succeeds
			// without a transition error or a duplicate audit row.
			wasNoop = true
		} else if !canAdminVerify(curStatus, req.Decision) {
			return nil, fmt.Errorf("%w: %s -> %s", ErrVerifyIllegalTransition, curStatus, req.Decision)
		} else {
			// reviewerID is bound as TWO separate parameters ($3 uuid, $5 text) even
			// though it's the same Go string — reusing one placeholder ($3) across a
			// bare uuid-column context and an explicit ::text cast made Postgres
			// unable to deduce a single type for it (SQLSTATE 42P08 "inconsistent
			// types deduced for parameter"), a real bug caught by this test.
			const upd = `
				UPDATE doctor_verifications
				SET status = $2, reviewer_id = $3, reviewer = $5, rejection_reason = $4,
				    decision_outcome = $2, reviewed_at = now(), decided_at = now(), updated_at = now()
				WHERE id = $1`
			if _, err := s.db.Exec(ctx, upd, verifID, req.Decision, reviewerID, reasonPtr, reviewerID); err != nil {
				return nil, fmt.Errorf("telemedicine: update verification: %w", err)
			}
		}
	case errors.Is(err, pgx.ErrNoRows):
		// No verification row exists yet for this doctor — insert one directly in
		// the decided state, following the same column set DecideMDCN writes.
		// Same $N-reused-across-incompatible-types pitfall as the UPDATE above —
		// reviewerID is bound as separate $3 (uuid) and $5 (text) parameters.
		const ins = `
			INSERT INTO doctor_verifications
				(user_id, status, kind, reviewer_id, reviewer, rejection_reason,
				 decision_outcome, submitted_at, reviewed_at, decided_at)
			VALUES ($1, $2, 'initial', $3, $5, $4, $2, now(), now(), now())
			RETURNING id`
		if err := s.db.QueryRow(ctx, ins, doctorUserID, req.Decision, reviewerID, reasonPtr, reviewerID).Scan(&verifID); err != nil {
			return nil, fmt.Errorf("telemedicine: insert verification: %w", err)
		}
	default:
		return nil, fmt.Errorf("telemedicine: load verification: %w", err)
	}

	// Mirror the decision onto doctor_profiles.verification when that row
	// exists, so assertDoctorApproved's OR'd signal (service.go) reflects the
	// admin decision immediately — same field the doctor module's review
	// service flips on approve/reject. A missing doctor_profiles row (not every
	// telemedicine doctor has one) is not an error; nothing to mirror onto.
	profileVerif := "rejected"
	if req.Decision == "approved" {
		// The narrow mirror only: TakeClinicianOffline would delist and log out the
		// clinician this call just cleared.
		profileVerif = "approved"
		_, _ = s.db.Exec(ctx, `UPDATE doctor_profiles SET verification=$2, updated_at=now() WHERE user_id=$1`,
			doctorUserID, profileVerif)
	} else if err := doctor.TakeClinicianOffline(ctx, s.db, doctorUserID, profileVerif); err != nil {
		// A refusal that only reached doctor_verifications would leave the rejected
		// clinician published, online and bookable, while the console reported success —
		// the HL-2 lesson in this file's own sibling module (doctor/service_mdcn_review.go:
		// "A failure here must not be swallowed"). The decision itself is already
		// committed, so the message says what did happen; re-rejecting heals it.
		return nil, fmt.Errorf("telemedicine: decision recorded but clinician not taken offline: %w", err)
	}

	// Skip the audit write on an idempotent replay (wasNoop) — no state actually
	// changed, so a second audit row would misrepresent the trail as two
	// distinct decisions.
	if s.audit != nil && !wasNoop {
		_ = s.audit.InsertAudit(ctx, reviewerID, "telemedicine.admin.doctor.verified", "doctor_verification", verifID, "",
			map[string]any{"decision": req.Decision, "reason": req.Reason, "doctor_user_id": doctorUserID})
	}

	decisionVal := req.Decision
	return &AdminDoctor{
		UserID:             doctorUserID,
		VerificationID:     &verifID,
		VerificationStatus: &decisionVal,
		RejectionReason:    reasonPtr,
	}, nil
}

// HTTP layer for the TELEMEDICINE-004 admin console. Routes
// are registered (RBAC-gated) in backend/internal/app/finance_routes.go.

// AdminGetDashboard handles GET /api/v1/telemedicine/admin/dashboard.
func (h *Handler) AdminGetDashboard(c *gin.Context) {
	dash, err := h.svc.GetAdminDashboard(c.Request.Context())
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{keyError: httperr.Msg(c, http.StatusInternalServerError, err)})
		return
	}
	c.JSON(http.StatusOK, gin.H{"data": dash})
}

// AdminListDoctors handles GET /api/v1/telemedicine/admin/doctors.
func (h *Handler) AdminListDoctors(c *gin.Context) {
	var q AdminDoctorListQuery
	if err := c.ShouldBindQuery(&q); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{keyError: httperr.Msg(c, http.StatusBadRequest, err)})
		return
	}
	items, total, err := h.svc.ListAdminDoctors(c.Request.Context(), q)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{keyError: httperr.Msg(c, http.StatusInternalServerError, err)})
		return
	}
	c.JSON(http.StatusOK, gin.H{"data": items, "total": total, "limit": q.Limit, "offset": q.Offset})
}

// AdminListAppointments handles GET /api/v1/telemedicine/admin/appointments.
func (h *Handler) AdminListAppointments(c *gin.Context) {
	var q AdminAppointmentListQuery
	if err := c.ShouldBindQuery(&q); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{keyError: httperr.Msg(c, http.StatusBadRequest, err)})
		return
	}
	items, total, err := h.svc.ListAdminAppointments(c.Request.Context(), q)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{keyError: httperr.Msg(c, http.StatusBadRequest, err)})
		return
	}
	c.JSON(http.StatusOK, gin.H{"data": items, "total": total, "limit": q.Limit, "offset": q.Offset})
}

// AdminVerifyDoctor handles POST /api/v1/telemedicine/admin/doctors/:userId/verify.
func (h *Handler) AdminVerifyDoctor(c *gin.Context) {
	doctorUserID := c.Param("userId")
	reviewerID := ginutil.UserID(c)
	var req AdminVerifyDoctorRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{keyError: httperr.Msg(c, http.StatusBadRequest, err)})
		return
	}
	item, err := h.svc.VerifyDoctor(c.Request.Context(), reviewerID, doctorUserID, req)
	if err != nil {
		switch {
		case errors.Is(err, ErrVerifyReasonRequired):
			c.JSON(http.StatusBadRequest, gin.H{keyError: httperr.Msg(c, http.StatusBadRequest, err)})
		case errors.Is(err, ErrVerifyIllegalTransition):
			c.JSON(http.StatusConflict, gin.H{keyError: httperr.Msg(c, http.StatusConflict, err)})
		default:
			c.JSON(http.StatusBadRequest, gin.H{keyError: httperr.Msg(c, http.StatusBadRequest, err)})
		}
		return
	}
	c.JSON(http.StatusOK, gin.H{"data": item})
}

// request/response types for the admin console (TELEMEDICINE-004).
// These are additive to model.go; nothing here changes the member-facing shapes.

// AdminDashboard aggregates platform-wide KPIs for the telemedicine admin console.
// Contrast with DoctorDashboard (model.go), which is ONE doctor's own view.
type AdminDashboard struct {
	TotalDoctors int `json:"total_doctors"`
	// DoctorsPendingApproval counts doctor_verifications rows whose CURRENT
	// (most-recent per user) status is not yet a terminal decision. The schema
	// (supabase/migrations/20260625000000_doctor_module.sql,
	// 20260815000600_doctor_mdcn_assisted_verification.sql) allows
	// 'unsubmitted','pending','needs_info','approved','rejected' — no
	// 'submitted'/'under_review' variant is ever written by any code path, so
	// only the values actually used are counted (pending + needs_info).
	DoctorsPendingApproval int `json:"doctors_pending_approval"`
	// DoctorsApproved is the mirror count: doctors whose current (most-recent)
	// verification status is 'approved'. Added so the admin console can show a
	// real "verified" figure instead of a client-side placeholder.
	DoctorsApproved      int `json:"doctors_approved"`
	AppointmentsThisWeek int `json:"appointments_this_week"`
	// PlatformRevenueKoboWeek is the platform's cut of every appointment
	// completed in the trailing 7 days: fee_kobo*15/100 (the 15% commission leg
	// of CompleteAppointment's settlement.Split) + platform_fee_kobo (the
	// ADR-044 booking fee, a 100%-platform leg). Integer floor arithmetic only —
	// see CompleteAppointment's comment for why `fee_kobo * 0.85` (float) was a
	// live bug (TELEMEDICINE-002) that must not be reintroduced here.
	PlatformRevenueKoboWeek int64 `json:"platform_revenue_kobo_week"`

	// Throughput figures, same revenue algebra as PlatformRevenueKoboWeek over a
	// trailing 30-day window. "Today" is by scheduled_at; "open" is booked/confirmed.
	ConsultationsToday        int                  `json:"consultations_today"`
	ConsultationsOpen         int                  `json:"consultations_open"`
	ConsultationsCompleted30d int                  `json:"consultations_completed_30d"`
	Cancellations30d          int                  `json:"cancellations_30d"`
	PlatformRevenueKobo30d    int64                `json:"platform_revenue_kobo_30d"`
	AvgRating                 float64              `json:"avg_rating"`
	PrescriptionsIssued30d    int                  `json:"prescriptions_issued_30d"`
	Specialties               []AdminSpecialtyStat `json:"specialties"`
	Activity                  []AdminActivity      `json:"activity"`
}

// AdminSpecialtyStat is one specialty row of the dashboard breakdown.
type AdminSpecialtyStat struct {
	Name             string `json:"name"`
	Clinicians       int    `json:"clinicians"`
	Consultations30d int    `json:"consultations_30d"`
}

// AdminActivity is one recent consultation event.
type AdminActivity struct {
	ID        string    `json:"id"`
	Kind      string    `json:"kind"`
	Label     string    `json:"label"`
	Ref       string    `json:"ref,omitempty"`
	CreatedAt time.Time `json:"created_at"`
}

// AdminDoctor is one row of the admin doctor roster — the FULL roster (unlike
// ListDoctors, which is availability-filtered for patients), joined with the
// doctor's real MDCN verification status (most-recent doctor_verifications row
// for that user_id).
type AdminDoctor struct {
	ID             string    `json:"id"`
	UserID         string    `json:"user_id"`
	Name           string    `json:"name"`
	Specialty      string    `json:"specialty"`
	ConsultFeeKobo int64     `json:"consult_fee_kobo"`
	IsAvailable    bool      `json:"is_available"`
	IsOnline       bool      `json:"is_online"`
	CreatedAt      time.Time `json:"created_at"`

	// Live aggregates over non-hidden reviews and completed appointments.
	Rating             float64 `json:"rating"`
	ReviewsCount       int     `json:"reviews_count"`
	ConsultationsTotal int     `json:"consultations_total"`

	// Verification fields are nullable: a doctor row can exist with zero
	// doctor_verifications rows (never submitted) — never fabricated.
	VerificationStatus *string    `json:"verification_status,omitempty"`
	VerificationID     *string    `json:"verification_id,omitempty"`
	MDCNNumber         *string    `json:"mdcn_number,omitempty"`
	SubmittedAt        *time.Time `json:"submitted_at,omitempty"`
	ReviewedAt         *time.Time `json:"reviewed_at,omitempty"`
	RejectionReason    *string    `json:"rejection_reason,omitempty"`
}

// AdminDoctorListQuery holds validated query params for the admin roster.
type AdminDoctorListQuery struct {
	Status string `form:"status"` // filters on verification status when set
	Limit  int    `form:"limit,default=20"`
	Offset int    `form:"offset,default=0"`
}

// AdminAppointment is a system-wide appointment row — every field the admin
// console needs to triage a booking, never scoped to the requesting caller.
type AdminAppointment struct {
	ID              string    `json:"id"`
	PatientID       string    `json:"patient_id"`
	DoctorID        string    `json:"doctor_id"`
	DoctorName      string    `json:"doctor_name,omitempty"`
	ScheduledAt     time.Time `json:"scheduled_at"`
	Status          string    `json:"status"`
	FeeKobo         int64     `json:"fee_kobo"`
	PlatformFeeKobo int64     `json:"platform_fee_kobo"`
	TotalKobo       int64     `json:"total_kobo"`
	CreatedAt       time.Time `json:"created_at"`

	Specialty          string `json:"specialty"`
	PrescriptionIssued bool   `json:"prescription_issued"`
	ConsultationType   string `json:"consultation_type"`
}

// AdminAppointmentListQuery holds validated query params for the system-wide
// appointment list.
type AdminAppointmentListQuery struct {
	Status string `form:"status"`
	From   string `form:"from"`   // RFC3339; filters scheduled_at >= From
	To     string `form:"to"`     // RFC3339; filters scheduled_at <  To
	Search string `form:"search"` // id/ref prefix or doctor-name substring
	Limit  int    `form:"limit,default=20"`
	Offset int    `form:"offset,default=0"`
}

// AdminVerifyDoctorRequest is the body for POST /telemedicine/admin/doctors/:userId/verify.
type AdminVerifyDoctorRequest struct {
	Decision string `json:"decision" binding:"required,oneof=approved rejected"`
	Reason   string `json:"reason"`
}
