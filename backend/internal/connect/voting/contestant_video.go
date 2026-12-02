package connectvoting

import "strings"

// The contestant video profile follows the photo's rule exactly, and for the same
// reason (see contestant_photo.go): contestants.video_url holds what the
// registration upload route returned — the whole upload blob, that blob's private
// previewUrl, a bare key, or a pasted external URL. None of the upload forms plays
// for a voter: the preview route answers 403 for everyone but the uploader, and
// signing the key here would promise bytes the bucket may never have received,
// because the upload route writes to R2 only when frontend-web has credentials and
// to its own disk otherwise.
//
// So the roster names frontend-web's video reader and lets the plane that stored
// the file answer — the arrangement the photo (/api/v1/contestants/<id>/photo),
// contest banners (/api/admin/contests/banner/) and Open Mic songs
// (/api/open-mic/songs/) already use. That reader also handles the one thing a
// photo never does: a player seeks, so it answers Range requests with slices.
const contestantVideoReaderPath = "/api/v1/contestants/"

// contestantVideoSuffix is appended to the reader path with the contestant id
// between them, mirroring the photo reader's <id>/photo shape.
const contestantVideoSuffix = "/video"

// videoUploadValue recognises a stored value the upload flow wrote, including the
// forms whose key could not be read out of it — a half-written blob or a route
// segment that does not decode. Those are ours, and ours-to-nobody: handing one
// back points the player at a 403 or at raw JSON.
func videoUploadValue(stored string) bool {
	s := strings.TrimSpace(stored)
	if strings.HasPrefix(s, "{") || strings.Contains(s, registrationUploadsPath) {
		return true
	}
	return strings.HasPrefix(strings.TrimPrefix(s, "/"), registrationKeyPrefix)
}

// resolveContestantVideo turns a stored video_url into something a voter's player
// can load: frontend-web's reader URL for a video the upload flow stored (the key
// must be readable — an unreadable upload value yields ""), the value itself when
// it is already an address we do not own (an absolute URL or a root-relative
// path), and "" for anything else, including a foreign bare object key that no
// reader of ours serves. An entry with no video gets no URL, so the client hides
// the player instead of rendering a broken one.
func (s *Service) resolveContestantVideo(stored, contestantID string) string {
	stored = strings.TrimSpace(stored)
	if stored == "" {
		return ""
	}
	if contestantPhotoKey(stored) != "" {
		// The same keyspace as the photo (registration/<userId>/<uuid>.<ext>), and
		// the reader needs the row's id to address it.
		if strings.TrimSpace(contestantID) == "" {
			return ""
		}
		return resolveWebRoute(contestantVideoReaderPath+contestantID+contestantVideoSuffix, s.mediaBase)
	}
	if videoUploadValue(stored) {
		return ""
	}
	// Only a real address plays. A bare foreign path (an Open Mic object key, say)
	// is neither ours to read nor reachable, and handing it to a <video> element is
	// how a broken player gets shipped; frontend-web's resolver drops the same
	// shape for the same reason.
	if strings.HasPrefix(stored, "/") || strings.Contains(stored, "://") {
		return stored
	}
	return ""
}

// withVideo resolves one entry's video profile in place. Composed at the same read
// boundaries as withPhoto, never in the scan: only the service knows this
// deployment's web origin.
func (s *Service) withVideo(e *RosterEntry) *RosterEntry {
	if e == nil {
		return nil
	}
	e.VideoURL = s.resolveContestantVideo(e.VideoURL, e.ContestantID)
	return e
}

func (s *Service) withVideoList(list []RosterEntry) []RosterEntry {
	for i := range list {
		s.withVideo(&list[i])
	}
	return list
}
