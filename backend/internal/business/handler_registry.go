// HTTP surface for the widened registry: reads, purchases and application tasks.
//
// Two conventions this file must not break:
//
//   - Every money route takes Idempotency-Key through ginutil.RequireIdempotencyKey, the same
//     helper the existing pay-fee and submit handlers use. A retry after a timeout must land on
//     the same ledger entry, and the only way to guarantee that is to refuse the call when the
//     caller has no key to replay.
//   - Every task route passes c.Param("id") and userID(c) down together. Ownership is enforced
//     in the SQL predicate (Repository.GetTask), so a foreign id is a 404 here for the same
//     reason it is a 404 in the domain: the API must not confirm that someone else's application
//     exists.
package business

import (
	"net/http"
	"strconv"
	"strings"

	"spotlight/backend/go-common/ginutil"
	"spotlight/backend/go-common/httperr"
	"spotlight/backend/internal/provider/cac"

	"github.com/gin-gonic/gin"
)

// registerRegistryRoutes mounts the new rails under an already-authenticated member group.
func (h *Handler) registerRegistryRoutes(b *gin.RouterGroup) {
	r := b.Group("/registry")
	// Free validation-plane reads.
	r.GET("/entity", h.RegistryEntity)
	r.GET("/entity/by-tin", h.RegistryEntityByTIN)
	r.GET("/affiliates", h.RegistryAffiliates)
	r.GET("/companies", h.RegistryCompanies)
	r.GET("/line-of-business", h.RegistryLineOfBusiness)
	r.GET("/annual-returns/outstanding", h.AnnualOutstanding)
	r.GET("/annual-returns/years", h.AnnualYears)
	r.GET("/annual-returns/quote", h.AnnualQuote)
	// Paid single-call rails.
	r.POST("/purchases", h.RegistryPurchase)
	// BN / LLC applications.
	r.GET("/tasks", h.RegistryTasks)
	r.POST("/tasks", h.RegistryCreateTask)
	r.GET("/tasks/:id", h.RegistryTask)
	r.PATCH("/tasks/:id", h.RegistryPatchTask)
	r.POST("/tasks/:id/steps", h.RegistryTaskStep)
	r.POST("/tasks/:id/submit", h.RegistryTaskSubmit)
}

// queryOrTrim reads a query parameter, trimmed.
func queryOrTrim(c *gin.Context, name string) string { return strings.TrimSpace(c.Query(name)) }

// limitQuery parses ?limit, leaving 0 for the domain default.
func limitQuery(c *gin.Context) int {
	v := strings.TrimSpace(c.Query("limit"))
	if v == "" {
		return 0
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < 0 {
		return 0
	}
	return n
}

// RegistryEntity answers "what does CAC hold for this RC/BN number" (and, with type=lp|llp, the
// partnership rows that only GET COMPANY returns). A number CAC does not know is a 404, not a
// 502 — that distinction is the feature.
func (h *Handler) RegistryEntity(c *gin.Context) {
	rc := queryOrTrim(c, "rc")
	if rc == "" {
		rc = queryOrTrim(c, "rcNumber")
	}
	out, err := h.svc.RegistryLookup(c.Request.Context(), rc, queryOrTrim(c, "type"))
	if err != nil {
		h.fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"data": out})
}

// RegistryEntityByTIN is the reverse read (?tin=).
func (h *Handler) RegistryEntityByTIN(c *gin.Context) {
	out, err := h.svc.RegistryLookupByTIN(c.Request.Context(), queryOrTrim(c, "tin"))
	if err != nil {
		h.fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"data": out})
}

// RegistryAffiliates answers "what is this person connected to".
//
// firstName and lastName are required query parameters and are NOT optional refinements of a
// phone number: CAC documents no phone-only search. The phone narrows the name search. The 422
// the domain returns says so, because a client that guessed the wrong shape deserves the reason.
func (h *Handler) RegistryAffiliates(c *gin.Context) {
	q := AffiliateSearch{
		FirstName:   queryOrTrim(c, "firstName"),
		LastName:    queryOrTrim(c, "lastName"),
		OtherName:   queryOrTrim(c, "otherName"),
		RCNumber:    queryOrTrim(c, "rc"),
		Phone:       queryOrTrim(c, "phone"),
		Email:       queryOrTrim(c, "email"),
		Gender:      queryOrTrim(c, "gender"),
		Nationality: queryOrTrim(c, "nationality"),
		Limit:       limitQuery(c),
	}
	out, err := h.svc.AffiliatesByIDentity(c.Request.Context(), q)
	if err != nil {
		h.fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"data": out, "count": len(out)})
}

// RegistryCompanies is the open company name search.
func (h *Handler) RegistryCompanies(c *gin.Context) {
	q := CompanySearch{
		Name:       queryOrTrim(c, "name"),
		SearchType: queryOrTrim(c, "searchType"),
		EntityType: queryOrTrim(c, "type"),
		RCNumber:   queryOrTrim(c, "rc"),
		Address:    queryOrTrim(c, "address"),
		Limit:      limitQuery(c),
	}
	out, err := h.svc.CompaniesByName(c.Request.Context(), q)
	if err != nil {
		h.fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"data": out, "count": len(out)})
}

// RegistryLineOfBusiness returns the registered sectors for an entity.
func (h *Handler) RegistryLineOfBusiness(c *gin.Context) {
	rc := queryOrTrim(c, "rc")
	if rc == "" {
		rc = queryOrTrim(c, "rcNumber")
	}
	out, err := h.svc.LineOfBusiness(c.Request.Context(), rc, queryOrTrim(c, "type"))
	if err != nil {
		h.fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"data": out})
}

// AnnualOutstanding lists the years CAC still expects.
func (h *Handler) AnnualOutstanding(c *gin.Context) {
	out, err := h.svc.OutstandingYears(c.Request.Context(), annualRC(c), queryOrTrim(c, "type"))
	if err != nil {
		h.fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"data": out})
}

// AnnualYears lists the filing years with CAC's own cost figure.
func (h *Handler) AnnualYears(c *gin.Context) {
	out, err := h.svc.FilingYears(c.Request.Context(), annualRC(c), queryOrTrim(c, "type"))
	if err != nil {
		h.fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"data": out})
}

// AnnualQuote pairs CAC's cost with the admin-set merchant price for the filing rail.
func (h *Handler) AnnualQuote(c *gin.Context) {
	out, err := h.svc.AnnualReturnsQuote(c.Request.Context(), annualRC(c), queryOrTrim(c, "type"))
	if err != nil {
		h.fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"data": out})
}

func annualRC(c *gin.Context) string {
	if v := queryOrTrim(c, "rc"); v != "" {
		return v
	}
	return queryOrTrim(c, "rcNumber")
}

// RegistryPurchase buys one priced rail. Money path: Idempotency-Key is mandatory.
func (h *Handler) RegistryPurchase(c *gin.Context) {
	idemKey, ok := ginutil.RequireIdempotencyKey(c)
	if !ok {
		return
	}
	var in PurchaseInput
	if err := c.ShouldBindJSON(&in); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{keyError: httperr.Msg(c, http.StatusBadRequest, err)})
		return
	}
	res, err := h.svc.Purchase(c.Request.Context(), userID(c), idemKey, in)
	if err != nil {
		h.fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"data": purchaseView(res)})
}

// purchaseView keeps the base64 of a freshly downloaded document in the response only, and
// strips CAC's raw envelope from every document we hand back.
func purchaseView(res *PurchaseReceipt) gin.H {
	out := gin.H{"task": res.Task, "replayed": res.Replayed}
	if res.Data != nil {
		out["data"] = res.Data
	}
	if res.Document != nil {
		out["document"] = clientDoc(*res.Document)
	}
	return out
}

func clientDoc(d cac.Document) gin.H {
	out := gin.H{}
	if d.URL != "" {
		out["url"] = d.URL
	}
	if d.FileName != "" {
		out["fileName"] = d.FileName
	}
	if d.MimeType != "" {
		out["mimeType"] = d.MimeType
	}
	if d.Base64 != "" {
		// The bytes arrive here and nowhere else: they are never written to the task row, so a
		// client that needs the file must save it from this response.
		out["base64"] = d.Base64
	}
	return out
}

// RegistryTasks lists the caller's own applications and purchases.
func (h *Handler) RegistryTasks(c *gin.Context) {
	out, err := h.svc.ListApplications(c.Request.Context(), userID(c), limitQuery(c))
	if err != nil {
		h.fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"data": out, "count": len(out)})
}

// RegistryCreateTask opens a BN or LLC draft.
func (h *Handler) RegistryCreateTask(c *gin.Context) {
	var body struct {
		Engine      string         `json:"engine"`
		Application map[string]any `json:"application"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{keyError: httperr.Msg(c, http.StatusBadRequest, err)})
		return
	}
	task, err := h.svc.CreateApplication(c.Request.Context(), userID(c), body.Engine, body.Application)
	if err != nil {
		h.fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"data": task})
}

// RegistryTask reads one owned task.
func (h *Handler) RegistryTask(c *gin.Context) {
	task, err := h.svc.Application(c.Request.Context(), userID(c), c.Param("id"))
	if err != nil {
		h.fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"data": task})
}

// RegistryPatchTask autosaves draft fields.
func (h *Handler) RegistryPatchTask(c *gin.Context) {
	var body map[string]any
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{keyError: httperr.Msg(c, http.StatusBadRequest, err)})
		return
	}
	task, err := h.svc.PatchApplication(c.Request.Context(), userID(c), c.Param("id"), body)
	if err != nil {
		h.fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"data": task})
}

// RegistryTaskStep runs one application stage (validate, register_company, register_shares, …).
func (h *Handler) RegistryTaskStep(c *gin.Context) {
	var body struct {
		Step string         `json:"step"`
		Data map[string]any `json:"data"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{keyError: httperr.Msg(c, http.StatusBadRequest, err)})
		return
	}
	res, err := h.svc.RunStep(c.Request.Context(), userID(c), c.Param("id"), body.Step, body.Data)
	if err != nil {
		h.fail(c, err)
		return
	}
	out := gin.H{"task": res.Task, "step": res.Step}
	if res.Data != nil {
		out["data"] = res.Data
	}
	if res.Document != nil {
		out["document"] = clientDoc(*res.Document)
	}
	c.JSON(http.StatusOK, gin.H{"data": out})
}

// RegistryTaskSubmit is the ₦20,000 / ₦100,000 gate: it charges the merchant, then files.
func (h *Handler) RegistryTaskSubmit(c *gin.Context) {
	idemKey, ok := ginutil.RequireIdempotencyKey(c)
	if !ok {
		return
	}
	var body map[string]any
	// The submit body may carry the proprietor's documents, for this call only — the same overlay
	// a step body gets. sanitizeDraft replaces file fields with a marker, so a submission that
	// relied on the stored row alone would forward "[omitted:file]" as a passport photograph.
	_ = c.ShouldBindJSON(&body)
	res, err := h.svc.SubmitApplication(c.Request.Context(), userID(c), c.Param("id"), idemKey, body)
	if err != nil {
		h.fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"data": res})
}
