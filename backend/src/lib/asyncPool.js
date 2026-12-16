// Bounded async pool shared by STT chunking, translation batches and QA chunks.
// Keeps provider pressure predictable: at most `limit` tasks in flight.
export async function mapWithConcurrency(items, limit, worker) {
  const list = Array.isArray(items) ? items : []
  const max = Math.max(1, Math.floor(Number(limit)) || 1)
  const results = new Array(list.length)
  let next = 0
  const runWorker = async () => {
    for (;;) {
      const index = next++
      if (index >= list.length) return
      results[index] = await worker(list[index], index)
    }
  }
  const workerCount = Math.min(max, list.length)
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()))
  return results
}

export default { mapWithConcurrency }
