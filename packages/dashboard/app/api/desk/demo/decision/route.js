// Forward bookmarked requests to the desk's rate-limited decision worker.
export function GET(request) {
  return new Response(null, { status: 307, headers: {
    Location: '/api/desk/live-decision' + new URL(request.url).search,
  } });
}
