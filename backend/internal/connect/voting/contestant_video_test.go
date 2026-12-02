package connectvoting

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"testing"
)

const videoObjectKey = "registration/4762acdb-e3c6-4d03-92e7-b5d9411b82e3/7cf1a204.mp4"

// The video profile is addressed exactly like the photo (same upload route, same
// keyspace) and resolved at the same read boundary; the difference is only which
// reader the roster names, because a video is served in byte slices to a player
// that seeks.
func TestResolveContestantVideoHandsOutTheReaderURL(t *testing.T) {
	seg := base64.RawURLEncoding.EncodeToString([]byte(videoObjectKey))
	const contestantID = "5af2241f-ddf0-44be-b9f9-39f7a48b15a7"
	want := "/api/v1/contestants/" + contestantID + "/video"

	stored := []struct {
		name string
		url  string
	}{
		{"upload json", fmt.Sprintf(`{"fileName":"a.mp4","previewUrl":"/api/registration/uploads/%s","storageKey":"%s"}`, seg, videoObjectKey)},
		{"preview route alone", "/api/registration/uploads/" + seg},
		{"object key alone", videoObjectKey},
	}

	t.Run("with no web origin configured the reader path stays root-relative", func(t *testing.T) {
		s := &Service{}
		for _, tc := range stored {
			if got := s.resolveContestantVideo(tc.url, contestantID); got != want {
				t.Errorf("%s: got %q, want %q", tc.name, got, want)
			}
		}
	})

	t.Run("absolutised under the web origin", func(t *testing.T) {
		s := &Service{mediaBase: "https://www.spotlightng.com/"}
		for _, tc := range stored {
			if got := s.resolveContestantVideo(tc.url, contestantID); got != "https://www.spotlightng.com"+want {
				t.Errorf("%s: got %q", tc.name, got)
			}
		}
	})

	t.Run("no contestant id means no addressable reader", func(t *testing.T) {
		s := &Service{}
		if got := s.resolveContestantVideo(videoObjectKey, ""); got != "" {
			t.Errorf("without a contestant id the answer must be empty, got %q", got)
		}
	})
}

func TestResolveContestantVideoRefusesOurUnusableValues(t *testing.T) {
	s := &Service{mediaBase: "https://www.spotlightng.com"}

	cases := []struct {
		name   string
		stored string
	}{
		{"unparseable json", `{"fileName":`},
		{"uploads route whose key is not ours", "/api/registration/uploads/" + base64.RawURLEncoding.EncodeToString([]byte("contests/banners/x.mp4"))},
		{"uploads route with an undecodable segment", "/api/registration/uploads/not-base64-%%"},
		{"uploads route with traversal", "/api/registration/uploads/" + base64.RawURLEncoding.EncodeToString([]byte("registration/../../etc/passwd"))},
		{"bare key with traversal", "registration/../../etc/passwd"},
		{"someone else's object key", "openmic/artist/clip.mp3"},
		{"empty", ""},
	}
	for _, tc := range cases {
		if got := s.resolveContestantVideo(tc.stored, "c1"); got != "" {
			t.Errorf("%s: got %q, want empty", tc.name, got)
		}
	}
}

// A pasted link is the applicant's own address and already plays: it must come
// back untouched, never rewritten under this deployment's origin.
func TestResolveContestantVideoPassesThroughForeignValues(t *testing.T) {
	s := &Service{mediaBase: "https://www.spotlightng.com"}

	for _, stored := range []string{
		"https://cdn.example/profile.mp4",
		"http://cdn.example/profile.mov",
		"/assets/video/reel.mp4",
	} {
		if got := s.resolveContestantVideo(stored, "c1"); got != stored {
			t.Errorf("%q changed to %q", stored, got)
		}
	}
}

func TestWithVideoResolvesTheRosterRows(t *testing.T) {
	s := &Service{}
	list := []RosterEntry{
		{ContestantID: "one", VideoURL: fmt.Sprintf(`{"storageKey":"%s"}`, videoObjectKey)},
		{ContestantID: "two", VideoURL: "https://cdn.example/profile.mp4"},
		{ContestantID: "three", VideoURL: `{"fileName":`},
		{ContestantID: "four"},
	}
	out := s.withVideoList(list)

	if want := "/api/v1/contestants/one/video"; out[0].VideoURL != want {
		t.Errorf("uploaded row: got %q, want %q", out[0].VideoURL, want)
	}
	if out[1].VideoURL != "https://cdn.example/profile.mp4" {
		t.Errorf("external row changed: %q", out[1].VideoURL)
	}
	if out[2].VideoURL != "" {
		t.Errorf("unusable upload value must resolve empty, got %q", out[2].VideoURL)
	}
	if out[3].VideoURL != "" {
		t.Errorf("no video must stay empty, got %q", out[3].VideoURL)
	}
}

// The field is a wire contract with the phone and the web roster: snake_case, and
// present even when empty (the client distinguishes "no video" by emptiness, not
// by absence, exactly like photo_url).
func TestRosterEntryVideoSerialisesAsVideoURL(t *testing.T) {
	raw, err := json.Marshal(RosterEntry{ContestantID: "one"})
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	value, ok := decoded["video_url"]
	if !ok {
		t.Fatalf("roster JSON has no video_url: %s", raw)
	}
	if value != "" {
		t.Errorf("empty video serialised as %v", value)
	}
}
