//! Registrable domain of a host, for the `third-party` and `domain=` rule options.
//!
//! adblock-rust can embed the whole Public Suffix List for this. FluxShield only filters requests
//! that a youtube.com or google.com page makes, and a request belongs to the same site when both
//! registrable domains match. For those pages the last two labels already decide that, so the
//! list, about a fifth of the module's code, is left out through the crate's own extension point.
//! Two-letter countries with a generic second level (`co.uk`, `com.au`) keep three labels.

use adblock::url_parser::{ResolvesDomain, set_domain_resolver};

/// Second-level names that countries use as suffixes.
const GENERIC: [&str; 9] = ["ac", "co", "com", "edu", "gob", "gov", "ne", "net", "org"];

/// Installs the resolver. Must run before the first rule or URL is parsed; later calls do nothing.
pub(crate) fn install() {
    // An error means that the same resolver is already in place.
    let _ = set_domain_resolver(Box::new(SiteResolver));
}

struct SiteResolver;

impl ResolvesDomain for SiteResolver {
    fn get_host_domain(&self, host: &str) -> (usize, usize) {
        let mut starts = host.rmatch_indices('.').map(|(dot, _)| dot + 1);
        let start = match (starts.next(), starts.next()) {
            (Some(_), Some(second)) if self.is_public_suffix(&host[second..]) => {
                starts.next().unwrap_or(0)
            }
            (Some(_), Some(second)) => second,
            _ => 0,
        };
        (start, host.len())
    }

    fn is_public_suffix(&self, domain: &str) -> bool {
        match domain.split_once('.') {
            None => true,
            Some((name, country)) => {
                country.len() == 2
                    && country.bytes().all(|byte| byte.is_ascii_alphabetic())
                    && GENERIC.contains(&name)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use adblock::request::Request;

    fn domain(host: &str) -> &str {
        let (start, end) = SiteResolver.get_host_domain(host);
        &host[start..end]
    }

    #[test]
    fn finds_the_registrable_domain() {
        for (host, expected) in [
            ("youtube.com", "youtube.com"),
            ("www.youtube.com", "youtube.com"),
            ("rr1---sn-a.googlevideo.com", "googlevideo.com"),
            ("a.b.example.co.uk", "example.co.uk"),
            ("example.com.au", "example.com.au"),
            ("co.uk", "co.uk"),
            ("ads.co.tv.example", "tv.example"),
            ("localhost", "localhost"),
            ("", ""),
        ] {
            assert_eq!(domain(host), expected);
        }
        for (name, suffix) in [
            ("com", true),
            ("co.uk", true),
            ("youtube.com", false),
            ("t.co", false),
        ] {
            assert_eq!(SiteResolver.is_public_suffix(name), suffix, "{name}");
        }
    }

    #[test]
    fn separates_own_requests_from_third_parties() {
        install();
        install();
        for page in [
            "https://www.youtube.com/tv",
            "https://accounts.google.com/o",
        ] {
            let site = page.split('.').nth(1).unwrap();
            for (host, owner) in [
                ("www.youtube.com", "youtube"),
                ("youtube.com", "youtube"),
                ("adservice.google.com", "google"),
                ("youtubei.googleapis.com", ""),
                ("rr1---sn-a.googlevideo.com", ""),
                ("notyoutube.com", ""),
                ("youtube.com.example.net", ""),
                ("www.google.co.uk", ""),
                ("google.com.mx", ""),
                ("8.8.8.8", ""),
                ("[2001:db8::1]", ""),
            ] {
                let request =
                    Request::new(&format!("https://{host}/a"), page, "script", "GET").unwrap();
                assert_eq!(request.is_third_party, owner != site, "{host} from {page}");
            }
        }
    }
}
