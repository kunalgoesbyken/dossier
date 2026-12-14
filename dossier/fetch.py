import ipaddress
import socket
import time
from html.parser import HTMLParser
from io import BytesIO
from urllib.parse import urljoin, urlsplit

import httpx
from pypdf import PdfReader

from dossier.checks import InputError

MAX_BYTES = 2 * 1024 * 1024
MAX_URL = 2000
MAX_REDIRECTS = 3
MAX_PDF_PAGES = 60
MAX_PDF_CHARS = 400_000
TRANSLATION_NETS = [ipaddress.ip_network(n) for n in ("64:ff9b::/96", "64:ff9b:1::/48", "2002::/16", "2001::/32")]
TIMEOUT = 10
HEADERS = {"User-Agent": "Dossier/1.0"}
HTML_TYPES = {"text/html", "application/xhtml+xml"}
TEXT_TYPES = HTML_TYPES | {"text/plain"}
PDF_TYPE = "application/pdf"
REDIRECTS = {301, 302, 303, 307, 308}
SKIP_TAGS = {"script", "style", "nav", "header", "footer", "aside", "noscript", "svg", "template", "form", "iframe", "head"}
BREAK_TAGS = {"p", "div", "br", "li", "ul", "ol", "tr", "table", "section", "article", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre"}
NOT_ALLOWED = "That web address is not allowed. Only public https pages can be read."


class TextParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.skipping = 0

    def handle_starttag(self, tag, attrs):
        if tag in SKIP_TAGS:
            self.skipping += 1
        elif tag in BREAK_TAGS:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in SKIP_TAGS:
            self.skipping = max(0, self.skipping - 1)
        elif tag in BREAK_TAGS:
            self.parts.append("\n")

    def handle_data(self, data):
        if not self.skipping:
            self.parts.append(data)


def tidy(text):
    lines = (" ".join(line.split()) for line in text.replace("\x00", "").splitlines())
    return "\n".join(line for line in lines if line)


def html_text(html):
    parser = TextParser()
    parser.feed(html)
    parser.close()
    return tidy("".join(parser.parts))


def pdf_text(data):
    try:
        reader = PdfReader(BytesIO(data))
        if reader.is_encrypted:
            raise InputError("That PDF is password protected.")
        parts, size = [], 0
        for page in reader.pages[:MAX_PDF_PAGES]:
            text = page.extract_text() or ""
            parts.append(text)
            size += len(text)
            if size > MAX_PDF_CHARS:
                break
        return tidy("\n".join(parts))
    except InputError:
        raise
    except Exception:
        raise InputError("That PDF could not be read.")


def decode(data, charset=None):
    for encoding in (charset, "utf-8-sig"):
        if not encoding:
            continue
        try:
            return data.decode(encoding)
        except (UnicodeDecodeError, LookupError):
            continue
    return data.decode("utf-8", errors="replace")


def readable(kind, data, charset=None):
    if kind == PDF_TYPE:
        text = pdf_text(data)
    elif kind in HTML_TYPES:
        text = html_text(decode(data, charset))
    else:
        text = tidy(decode(data, charset))
    if not text:
        raise InputError("No readable text was found.")
    return text


def read_upload(filename, data):
    name = (filename or "").lower()
    if name.endswith(".pdf"):
        return readable(PDF_TYPE, data)
    if name.endswith(".txt"):
        try:
            text = tidy(data.decode("utf-8-sig"))
        except UnicodeDecodeError:
            raise InputError("The file is not plain text in UTF-8.")
        if not text:
            raise InputError("No readable text was found.")
        return text
    raise InputError("Only .txt and .pdf files can be read.")


def public_addresses(host):
    try:
        infos = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    except (socket.gaierror, UnicodeError):
        raise InputError("That web address could not be found.")
    addresses = []
    for info in infos:
        address = ipaddress.ip_address(info[4][0].split("%")[0])
        address = getattr(address, "ipv4_mapped", None) or address
        if address.version == 6 and any(address in net for net in TRANSLATION_NETS):
            raise InputError(NOT_ALLOWED)
        if not address.is_global or address.is_multicast:
            raise InputError(NOT_ALLOWED)
        addresses.append(address)
    if not addresses:
        raise InputError("That web address could not be found.")
    return sorted(addresses, key=lambda a: a.version)


def read_body(response, deadline):
    length = response.headers.get("content-length")
    if length and length.isdigit() and int(length) > MAX_BYTES:
        raise InputError("That page is larger than 2 MB.")
    chunks, size = [], 0
    for chunk in response.iter_bytes():
        size += len(chunk)
        if size > MAX_BYTES:
            raise InputError("That page is larger than 2 MB.")
        if time.monotonic() > deadline:
            raise InputError("The page took too long to load.")
        chunks.append(chunk)
    return b"".join(chunks)


def handle(response, url, deadline):
    if response.status_code in REDIRECTS:
        location = response.headers.get("location")
        if not location:
            raise InputError("The page redirected without saying where.")
        return urljoin(url, location), None, None
    if response.status_code != 200:
        raise InputError("The page could not be loaded.")
    media = response.headers.get("content-type", "").split(";")[0].strip().lower()
    if media not in TEXT_TYPES and media != PDF_TYPE:
        raise InputError("Only web pages, plain text and PDF files can be read.")
    return None, media, (read_body(response, deadline), response.charset_encoding)


def hop(url, deadline):
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        raise InputError(NOT_ALLOWED)
    if parts.scheme != "https" or not parts.hostname or parts.username or parts.password or port not in (None, 443) or len(url) > MAX_URL:
        raise InputError(NOT_ALLOWED)
    for address in public_addresses(parts.hostname):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise InputError("The page took too long to load.")
        pinned = httpx.URL(url).copy_with(host=str(address))
        try:
            with httpx.Client(trust_env=False, follow_redirects=False, timeout=remaining, headers={**HEADERS, "Host": parts.netloc}) as client:
                with client.stream("GET", pinned, extensions={"sni_hostname": parts.hostname}) as response:
                    return handle(response, url, deadline)
        except httpx.HTTPError:
            continue
    raise InputError("The page could not be reached.")


def fetch_url(url):
    if not isinstance(url, str) or not url.strip():
        raise InputError("url is required")
    url = url.strip()
    deadline = time.monotonic() + TIMEOUT
    for _ in range(MAX_REDIRECTS + 1):
        location, media, body = hop(url, deadline)
        if location is None:
            data, charset = body
            return readable(media, data, charset)
        url = location
    raise InputError("The page redirected too many times.")
