// A chain's buffer over these registrations and addresses, built the way
// `Runtime.makeChain` builds it: what a source reads its registrations from.
let forChain = (
  ~ecosystem=Ecosystem.Evm,
  ~onEventRegistrations: array<'registration>,
  ~onBlockRegistrations=[],
  ~chainStartBlock=0,
  ~addressStore,
  ~shouldChecksum=false,
) =>
  ChainBuffer.makeForChain(
    ~ecosystem,
    ~onEventRegistrations=onEventRegistrations->(
      Utils.magic: array<'registration> => array<Internal.onEventRegistration>
    ),
    ~onBlockRegistrations,
    ~chainStartBlock,
    ~shouldChecksum,
    ~addressStore,
  )
